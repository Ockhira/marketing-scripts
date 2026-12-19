/**
 * Google Ads conversion goal configuration change watch
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Says what changed in the account's conversion setup since the last run, and
 * which campaigns now bid toward a different definition of a conversion.
 *
 * Smart Bidding optimises toward the primary conversion actions in the goals a
 * campaign uses. Flip one action from secondary to primary, let a platform app
 * create a new Purchase action, switch a campaign to campaign-specific goals,
 * change a counting type or a default value, and every campaign using that
 * goal starts re-learning (Google says one to two conversion cycles in most
 * cases). The CPA jump that follows usually gets read as performance.
 *
 * The Google Ads API's change history resource (change_event) does not list
 * conversion actions or goals among its resource types, so this script keeps
 * its own snapshot in a Sheet tab and diffs it on every run. It reads five configuration tables:
 *   conversion_action             status, primary_for_goal, category, origin,
 *                                 counting_type, value settings, lookback
 *                                 windows, attribution model
 *   customer_conversion_goal      account-default goals and whether biddable
 *   campaign_conversion_goal      campaign-specific goals and whether biddable
 *   conversion_goal_campaign_config  per campaign: account or campaign goals,
 *                                 and any custom goal
 *   custom_conversion_goal        custom goals and the actions inside them
 * plus each campaign's bidding strategy and cost over the last costDays days,
 * so changes can be ranked by the spend they reach.
 *
 * From those it works out, for every campaign, the set of conversion actions
 * that campaign bids toward (its "bidding set"), before and after:
 *   account goals      primary, enabled actions whose category and origin
 *                      form a biddable account-default goal
 *   campaign goals     the same, against that campaign's own goal list
 *   custom goal        every enabled action listed in the custom goal (a custom
 *                      goal can include secondary actions)
 *
 * Changes are filed as:
 *   bidding_set_changed    a campaign on a conversion-based strategy now bids
 *                          toward a different set of actions (listed by cost)
 *   bidding_setting_changed  counting, value, lookback or attribution changed
 *                          on an action inside at least one bidding set
 *   reporting_change       any other change to an action or goal (secondary
 *                          actions, campaigns on manual bidding, new
 *                          secondary actions)
 *   label_only             a rename
 *
 * Refusals: the snapshot belongs to another account, or this run read no
 * conversion actions while the snapshot holds some (a failed read would
 * otherwise look like everything was removed). The snapshot is not
 * overwritten on a refusal.
 *
 * First run: no snapshot yet, so it saves one and reports today's bidding sets
 * as a baseline. Changes made before the first run are not visible.
 *
 * It never edits a conversion action, goal, campaign, bid or budget. Its only
 * writes are the snapshot and log tabs in the Sheet you name.
 *
 * Preview covers every AdsApp call below, but the Sheet still writes and email
 * still sends during a preview. To preview with no writes at all, leave
 * sheetUrl and emailAddress blank: the script then reads, builds today's
 * bidding sets and logs them, and saves nothing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing changed, so a silent schedule means something broke.
 */

var CONFIG = {
  sheetUrl: '',            // Sheet that holds the snapshot and change log. Blank = read and log only, nothing saved.
  emailAddress: '',        // Blank = no email. Sends live even during Preview.
  emailWhenNoChange: true, // false = only email when something changed (the log still carries the heartbeat).
  costDays: 30,            // Cost window used to rank campaigns, ending yesterday.
  maxRowsToLog: 100,
};

var SNAPSHOT_TAB = 'goal_snapshot';
var LOG_TAB = 'goal_changes';

var SMART_STRATEGIES = ['TARGET_CPA', 'TARGET_ROAS', 'MAXIMIZE_CONVERSIONS', 'MAXIMIZE_CONVERSION_VALUE'];
var TIER_ORDER = { bidding_set_changed: 0, bidding_setting_changed: 1, reporting_change: 2, label_only: 3 };
var BIDDING_FIELDS = ['countingType', 'defaultValue', 'alwaysUseDefaultValue', 'clickLookbackDays',
  'viewLookbackDays', 'attributionModel'];

var FIRST_CHECKS = 'Before reverting anything: check Change history in the Google Ads interface for who made ' +
  'the edit and when, ask whether it was ' +
  'intended, and remember that reverting is a second change: Smart Bidding re-learns again either way.';

function main() {
  var account = AdsApp.currentAccount();
  var timeZone = account.getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = { start: addDaysYmd(todayYmd, -CONFIG.costDays), end: addDaysYmd(todayYmd, -1) };

  var fetched = fetchState(window);
  var current = buildState(fetched.raw, account.getCustomerId(), todayYmd);
  var store = CONFIG.sheetUrl ? openStore(CONFIG.sheetUrl) : null;
  var previous = store ? readSnapshot(store) : null;
  var report = buildReport({ previous: previous, current: current, notes: fetched.notes, stored: !!store }, CONFIG);

  logReport(report);
  if (store && !report.summary.refused) {
    writeSnapshot(store, current);
    appendLog(store, report, todayYmd);
  }
  if (CONFIG.emailAddress && (CONFIG.emailWhenNoChange || report.items.length || report.summary.refused)) {
    sendEmail(report, CONFIG.emailAddress, account.getName());
  }
}

// ---------------------------------------------------------------------------
// AdsApp / MailApp / SpreadsheetApp boundary. Thin on purpose.
// ---------------------------------------------------------------------------

var ACTION_FIELDS_FULL = ['conversion_action.id', 'conversion_action.name', 'conversion_action.status',
  'conversion_action.type', 'conversion_action.category', 'conversion_action.origin',
  'conversion_action.primary_for_goal', 'conversion_action.counting_type',
  'conversion_action.value_settings.default_value', 'conversion_action.value_settings.always_use_default_value',
  'conversion_action.click_through_lookback_window_days', 'conversion_action.view_through_lookback_window_days',
  'conversion_action.attribution_model_settings.attribution_model'];
var ACTION_FIELDS_MIN = ACTION_FIELDS_FULL.slice(0, 8);

function stateQueries(window) {
  return {
    actionsFull: 'SELECT ' + ACTION_FIELDS_FULL.join(', ') + ' FROM conversion_action',
    actionsMin: 'SELECT ' + ACTION_FIELDS_MIN.join(', ') + ' FROM conversion_action',
    customerGoals: 'SELECT customer_conversion_goal.category, customer_conversion_goal.origin, ' +
      'customer_conversion_goal.biddable FROM customer_conversion_goal',
    campaignGoals: 'SELECT campaign.id, campaign_conversion_goal.category, campaign_conversion_goal.origin, ' +
      "campaign_conversion_goal.biddable FROM campaign_conversion_goal WHERE campaign.status != 'REMOVED'",
    campaignConfigs: 'SELECT campaign.id, conversion_goal_campaign_config.goal_config_level, ' +
      'conversion_goal_campaign_config.custom_conversion_goal FROM conversion_goal_campaign_config ' +
      "WHERE campaign.status != 'REMOVED'",
    customGoals: 'SELECT custom_conversion_goal.resource_name, custom_conversion_goal.id, ' +
      'custom_conversion_goal.name, custom_conversion_goal.status, custom_conversion_goal.conversion_actions ' +
      'FROM custom_conversion_goal',
    campaigns: 'SELECT campaign.id, campaign.name, campaign.status, campaign.bidding_strategy_type, ' +
      "metrics.cost_micros FROM campaign WHERE campaign.status != 'REMOVED' " +
      "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  };
}

/**
 * Each table is read on its own, so one rejected field costs one table, not
 * the run. The conversion-action read falls back to a minimal field list; a
 * table that cannot be read at all is named in notes and diffed as unknown,
 * never as empty.
 */
function fetchState(window) {
  var q = stateQueries(window);
  var raw = {};
  var notes = [];
  try {
    raw.actions = runSearch(q.actionsFull);
  } catch (e) {
    notes.push('value, lookback and attribution fields not read (' + e + ')');
    raw.actions = runSearch(q.actionsMin);
  }
  ['customerGoals', 'campaignGoals', 'campaignConfigs', 'customGoals', 'campaigns'].forEach(function(name) {
    try {
      raw[name] = runSearch(q[name]);
    } catch (e) {
      notes.push(name + ' not read (' + e + ')');
      raw[name] = null;
    }
  });
  return { raw: raw, notes: notes };
}

function runSearch(query) {
  var rows = [];
  var iterator = AdsApp.search(query);
  while (iterator.hasNext()) {
    rows.push(iterator.next());
  }
  return rows;
}

function openStore(sheetUrl) {
  var ss = SpreadsheetApp.openByUrl(sheetUrl);
  return {
    snapshot: ss.getSheetByName(SNAPSHOT_TAB) || ss.insertSheet(SNAPSHOT_TAB),
    log: ss.getSheetByName(LOG_TAB) || ss.insertSheet(LOG_TAB),
  };
}

/** The snapshot is one JSON document split across column A, 40,000 characters a cell. */
function readSnapshot(store) {
  var last = store.snapshot.getLastRow();
  if (last < 1) return null;
  var text = store.snapshot.getRange(1, 1, last, 1).getValues().map(function(r) { return r[0]; }).join('');
  if (!text) return null;
  return JSON.parse(text);
}

function writeSnapshot(store, state) {
  var text = JSON.stringify(state);
  var chunks = [];
  for (var i = 0; i < text.length; i += 40000) chunks.push([text.slice(i, i + 40000)]);
  store.snapshot.clearContents();
  store.snapshot.getRange(1, 1, chunks.length, 1).setValues(chunks);
}

function appendLog(store, report, todayYmd) {
  var sheet = store.log;
  var headers = ['runDate', 'tier', 'object', 'name', 'field', 'before', 'after', 'campaigns', 'campaignCost30d',
    'detail', 'reviewed'];
  if (sheet.getLastRow() === 0) sheet.appendRow(headers);
  sheet.appendRow([todayYmd, 'heartbeat', '', '', '', '', '', '', '', report.heartbeat, '']);
  report.items.forEach(function(it) {
    sheet.appendRow([todayYmd, it.tier, it.object, it.name, it.field || '', fmt(it.before), fmt(it.after),
      (it.campaigns || []).join('; '), it.exposedCost || 0, it.detail || '', '']);
  });
}

function logReport(report) {
  formatReportLines(report, CONFIG.maxRowsToLog).forEach(function(line) {
    Logger.log(line);
  });
}

function sendEmail(report, address, accountName) {
  var s = report.summary;
  var subject = 'Conversion goal changes: ' + (s.refused ? 'refused (' + s.refused + ')' :
    s.baseline ? 'baseline saved' :
    s.tiers.bidding_set_changed + ' campaigns bid differently, ' + report.items.length + ' changes') +
    ' (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

// ---------------------------------------------------------------------------
// Pure logic. No Google Apps Script services below this line, so this half of
// the file runs unchanged under Node for fixture testing.
// ---------------------------------------------------------------------------

function addDaysYmd(ymd, days) {
  var parts = ymd.split('-').map(Number);
  var d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  d.setUTCDate(d.getUTCDate() + days);
  var mm = String(d.getUTCMonth() + 1);
  var dd = String(d.getUTCDate());
  return d.getUTCFullYear() + '-' + (mm.length < 2 ? '0' + mm : mm) + '-' + (dd.length < 2 ? '0' + dd : dd);
}

function fmt(v) {
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return v.join(', ');
  return String(v);
}

function idFromResource(rn) {
  var s = String(rn || '');
  return s.slice(s.lastIndexOf('/') + 1);
}

function goalKey(category, origin) { return String(category) + '|' + String(origin); }

/** Turns raw AdsApp rows into the snapshot shape. Tables that failed to read stay null. */
function buildState(raw, customerId, takenOn) {
  var state = { customerId: String(customerId), takenOn: takenOn, actions: {}, customerGoals: null,
    campaignGoals: null, campaignConfigs: null, customGoals: null, campaigns: {} };
  (raw.actions || []).forEach(function(row) {
    var a = row.conversionAction || {};
    if (a.id === undefined || a.id === null) return;
    var v = a.valueSettings || {};
    var am = a.attributionModelSettings || {};
    state.actions[String(a.id)] = {
      name: String(a.name || ''), status: String(a.status || ''), type: String(a.type || ''),
      category: String(a.category || ''), origin: String(a.origin || ''), primary: a.primaryForGoal === true,
      countingType: String(a.countingType || ''),
      defaultValue: v.defaultValue === undefined ? null : Number(v.defaultValue),
      alwaysUseDefaultValue: v.alwaysUseDefaultValue === undefined ? null : v.alwaysUseDefaultValue === true,
      clickLookbackDays: a.clickThroughLookbackWindowDays === undefined ? null : Number(a.clickThroughLookbackWindowDays),
      viewLookbackDays: a.viewThroughLookbackWindowDays === undefined ? null : Number(a.viewThroughLookbackWindowDays),
      attributionModel: am.attributionModel === undefined ? null : String(am.attributionModel),
    };
  });
  if (raw.customerGoals) {
    state.customerGoals = {};
    raw.customerGoals.forEach(function(row) {
      var g = row.customerConversionGoal || {};
      state.customerGoals[goalKey(g.category, g.origin)] = g.biddable === true;
    });
  }
  if (raw.campaignGoals) {
    state.campaignGoals = {};
    raw.campaignGoals.forEach(function(row) {
      var id = String((row.campaign || {}).id);
      var g = row.campaignConversionGoal || {};
      (state.campaignGoals[id] = state.campaignGoals[id] || {})[goalKey(g.category, g.origin)] = g.biddable === true;
    });
  }
  if (raw.campaignConfigs) {
    state.campaignConfigs = {};
    raw.campaignConfigs.forEach(function(row) {
      var c = row.conversionGoalCampaignConfig || {};
      state.campaignConfigs[String((row.campaign || {}).id)] = {
        level: String(c.goalConfigLevel || 'CUSTOMER'),
        customGoal: c.customConversionGoal ? idFromResource(c.customConversionGoal) : '',
      };
    });
  }
  if (raw.customGoals) {
    state.customGoals = {};
    raw.customGoals.forEach(function(row) {
      var g = row.customConversionGoal || {};
      var id = String(g.id !== undefined ? g.id : idFromResource(g.resourceName));
      state.customGoals[id] = { name: String(g.name || ''), status: String(g.status || ''),
        actions: (g.conversionActions || []).map(idFromResource).sort() };
    });
  }
  (raw.campaigns || []).forEach(function(row) {
    var c = row.campaign || {};
    var id = String(c.id);
    var prev = state.campaigns[id];
    var cost = Number((row.metrics || {}).costMicros || 0) / 1e6;
    state.campaigns[id] = { name: String(c.name || ''), strategy: String(c.biddingStrategyType || ''),
      cost: Math.round(((prev ? prev.cost : 0) + cost) * 100) / 100 };
  });
  // Campaigns with goal config but no cost row in the window still need a name slot.
  Object.keys(state.campaignConfigs || {}).forEach(function(id) {
    if (!state.campaigns[id]) state.campaigns[id] = { name: 'campaign ' + id, strategy: '', cost: 0 };
  });
  return state;
}

/**
 * The actions a campaign bids toward. Returns null when a table it depends on
 * was not read, so an unread table is never mistaken for an empty one.
 */
function biddingSet(state, campaignId) {
  if (!state.campaignConfigs || !state.customerGoals) return null;
  var cfg = state.campaignConfigs[campaignId] || { level: 'CUSTOMER', customGoal: '' };
  var ids = Object.keys(state.actions);
  var out;
  if (cfg.customGoal) {
    if (!state.customGoals) return null;
    var cg = state.customGoals[cfg.customGoal];
    out = (cg ? cg.actions : []).filter(function(id) {
      return state.actions[id] && state.actions[id].status === 'ENABLED';
    });
  } else {
    var goals;
    if (cfg.level === 'CAMPAIGN') {
      if (!state.campaignGoals) return null;
      goals = state.campaignGoals[campaignId] || {};
    } else {
      goals = state.customerGoals;
    }
    out = ids.filter(function(id) {
      var a = state.actions[id];
      return a.status === 'ENABLED' && a.primary && goals[goalKey(a.category, a.origin)] === true;
    });
  }
  return out.sort();
}

function isSmart(strategy) { return SMART_STRATEGIES.indexOf(strategy) !== -1; }

function round2(value) { return Math.round(value * 100) / 100; }

function actionLabel(state, id) {
  var a = state.actions[id];
  return a ? a.name : 'action ' + id;
}

/** A campaign the previous snapshot never saw: its settings are a starting point, not a change. */
function isNewCampaign(prev, cid) {
  return !(prev.campaigns && prev.campaigns[cid]) && !(prev.campaignConfigs && prev.campaignConfigs[cid]);
}

/** Campaigns seen in both snapshots whose bidding set contains the action in either state. */
function campaignsBiddingOn(prev, cur, actionId) {
  var out = [];
  Object.keys(cur.campaigns).forEach(function(cid) {
    if (isNewCampaign(prev, cid)) return;
    var before = biddingSet(prev, cid) || [];
    var after = biddingSet(cur, cid) || [];
    if (before.indexOf(actionId) !== -1 || after.indexOf(actionId) !== -1) out.push(cid);
  });
  return out;
}

function exposure(cur, cids) {
  var list = cids.slice().sort(function(a, b) { return cur.campaigns[b].cost - cur.campaigns[a].cost; });
  return {
    campaigns: list.map(function(cid) { return cur.campaigns[cid].name; }),
    exposedCost: round2(list.reduce(function(s, cid) { return s + cur.campaigns[cid].cost; }, 0)),
    smart: list.some(function(cid) { return isSmart(cur.campaigns[cid].strategy); }),
  };
}

function diffActions(prev, cur, items) {
  var ids = {};
  Object.keys(prev.actions).concat(Object.keys(cur.actions)).forEach(function(id) { ids[id] = true; });
  Object.keys(ids).sort().forEach(function(id) {
    var b = prev.actions[id];
    var a = cur.actions[id];
    var exp = exposure(cur, campaignsBiddingOn(prev, cur, id).filter(function(cid) {
      return isSmart(cur.campaigns[cid].strategy);
    }));
    var name = (a || b).name;
    if (!b) {
      items.push({ object: 'conversion_action ' + id, name: name, field: 'created', before: null,
        after: a.status + (a.primary ? ', primary' : ', secondary') + ', ' + a.category + ', ' + a.origin,
        tier: exp.campaigns.length ? 'bidding_setting_changed' : 'reporting_change', campaigns: exp.campaigns,
        exposedCost: exp.exposedCost, detail: 'New conversion action' + (exp.campaigns.length ?
          '; Smart Bidding campaigns now count it' : '; not in any Smart Bidding campaign\'s goals') });
      return;
    }
    if (!a) {
      items.push({ object: 'conversion_action ' + id, name: name, field: 'missing', before: b.status, after: null,
        tier: exp.campaigns.length ? 'bidding_setting_changed' : 'reporting_change', campaigns: exp.campaigns,
        exposedCost: exp.exposedCost, detail: 'No longer returned by the API' });
      return;
    }
    if (a.name !== b.name) {
      items.push({ object: 'conversion_action ' + id, name: a.name, field: 'name', before: b.name, after: a.name,
        tier: 'label_only', campaigns: [], exposedCost: 0, detail: '' });
    }
    ['status', 'primary', 'category', 'origin'].concat(BIDDING_FIELDS).forEach(function(f) {
      if (a[f] === null || b[f] === null || a[f] === undefined || b[f] === undefined) return; // field not read on one side
      if (a[f] === b[f]) return;
      var bidding = exp.campaigns.length > 0;
      items.push({ object: 'conversion_action ' + id, name: a.name, field: f, before: b[f], after: a[f],
        tier: bidding ? 'bidding_setting_changed' : 'reporting_change', campaigns: exp.campaigns,
        exposedCost: exp.exposedCost, detail: bidding ? 'Inside the bidding set of ' + exp.campaigns.length +
          ' Smart Bidding campaign' + (exp.campaigns.length === 1 ? '' : 's') : 'Not in any Smart Bidding set' });
    });
  });
}

function diffGoals(prev, cur, items) {
  if (prev.customerGoals && cur.customerGoals) {
    var keys = {};
    Object.keys(prev.customerGoals).concat(Object.keys(cur.customerGoals)).forEach(function(k) { keys[k] = true; });
    Object.keys(keys).sort().forEach(function(k) {
      var b = prev.customerGoals[k];
      var a = cur.customerGoals[k];
      if (b === a) return;
      items.push({ object: 'account goal', name: k.replace('|', ' / '), field: 'biddable',
        before: b === undefined ? null : b, after: a === undefined ? null : a, tier: 'reporting_change',
        campaigns: [], exposedCost: 0, detail: 'Account-default goal; campaign effect listed under bidding_set_changed' });
    });
  }
  if (prev.campaignConfigs && cur.campaignConfigs) {
    Object.keys(cur.campaignConfigs).sort().forEach(function(cid) {
      var b = prev.campaignConfigs[cid];
      var a = cur.campaignConfigs[cid];
      if (!b) return; // new campaign: its set shows as a baseline line, not a change
      var name = cur.campaigns[cid] ? cur.campaigns[cid].name : cid;
      if (a.level !== b.level) {
        items.push({ object: 'campaign goal config', name: name, field: 'goal_config_level', before: b.level,
          after: a.level, tier: 'reporting_change', campaigns: [name], exposedCost: 0,
          detail: 'Switched between account-default and campaign-specific goals' });
      }
      if (a.customGoal !== b.customGoal) {
        var label = function(id) {
          return id ? ((cur.customGoals && cur.customGoals[id]) || (prev.customGoals && prev.customGoals[id]) ||
            { name: 'custom goal ' + id }).name : '(none)';
        };
        items.push({ object: 'campaign goal config', name: name, field: 'custom_goal', before: label(b.customGoal),
          after: label(a.customGoal), tier: 'reporting_change', campaigns: [name], exposedCost: 0, detail: '' });
      }
    });
  }
  if (prev.customGoals && cur.customGoals) {
    Object.keys(cur.customGoals).sort().forEach(function(id) {
      var b = prev.customGoals[id];
      var a = cur.customGoals[id];
      if (!b) return;
      if (a.actions.join(',') !== b.actions.join(',')) {
        items.push({ object: 'custom goal ' + id, name: a.name, field: 'actions',
          before: b.actions.map(function(x) { return actionLabel(prev, x); }),
          after: a.actions.map(function(x) { return actionLabel(cur, x); }), tier: 'reporting_change',
          campaigns: [], exposedCost: 0, detail: 'Campaign effect listed under bidding_set_changed' });
      }
    });
  }
}

/** One row per campaign whose bidding set differs; the decision-level view of every change above. */
function diffBiddingSets(prev, cur, items) {
  var count = 0;
  Object.keys(cur.campaigns).forEach(function(cid) {
    if (isNewCampaign(prev, cid)) return;
    var before = biddingSet(prev, cid);
    var after = biddingSet(cur, cid);
    if (!before || !after) return;
    var added = after.filter(function(x) { return before.indexOf(x) === -1; });
    var removed = before.filter(function(x) { return after.indexOf(x) === -1; });
    if (!added.length && !removed.length) return;
    var c = cur.campaigns[cid];
    var smart = isSmart(c.strategy);
    if (smart) count++;
    items.push({ object: 'campaign', name: c.name, field: 'bidding_set',
      before: before.map(function(x) { return actionLabel(prev, x); }),
      after: after.map(function(x) { return actionLabel(cur, x); }),
      tier: smart ? 'bidding_set_changed' : 'reporting_change', campaigns: [c.name], exposedCost: c.cost,
      detail: (added.length ? 'now counts ' + added.map(function(x) { return actionLabel(cur, x); }).join(', ') : '') +
        (added.length && removed.length ? '; ' : '') +
        (removed.length ? 'no longer counts ' + removed.map(function(x) { return actionLabel(prev, x); }).join(', ') : '') +
        (after.length === 0 ? '; NOTHING left to bid toward' : '') +
        (smart ? ' (' + c.strategy + ')' : ' (' + (c.strategy || 'strategy unknown') + ': reporting only)') });
  });
  return count;
}

function baselineLines(cur) {
  return Object.keys(cur.campaigns)
    .filter(function(cid) { return isSmart(cur.campaigns[cid].strategy); })
    .sort(function(a, b) { return cur.campaigns[b].cost - cur.campaigns[a].cost; })
    .map(function(cid) {
      var set = biddingSet(cur, cid);
      var c = cur.campaigns[cid];
      return c.name + ' (' + c.strategy + ', cost ' + c.cost + '): ' +
        (set === null ? 'goal tables not read' : set.length ? set.map(function(x) { return actionLabel(cur, x); }).join(', ') :
          'NOTHING to bid toward');
    });
}

function buildReport(input, config) {
  var prev = input.previous;
  var cur = input.current;
  var notes = (input.notes || []).slice();
  var nActions = Object.keys(cur.actions).length;
  var smartIds = Object.keys(cur.campaigns).filter(function(cid) { return isSmart(cur.campaigns[cid].strategy); });
  var emptySets = smartIds.filter(function(cid) {
    var s = biddingSet(cur, cid);
    return s !== null && s.length === 0;
  }).map(function(cid) { return cur.campaigns[cid].name; });
  var summary = { refused: '', baseline: false, actions: nActions, smartCampaigns: smartIds.length,
    tiers: { bidding_set_changed: 0, bidding_setting_changed: 0, reporting_change: 0, label_only: 0 },
    exposedCost: 0, emptyBiddingSets: emptySets, stored: input.stored };
  var report = { summary: summary, items: [], baseline: [], notes: notes, heartbeat: '' };

  if (prev && prev.customerId && prev.customerId !== cur.customerId) {
    summary.refused = 'snapshot_other_account';
  } else if (prev && nActions === 0 && Object.keys(prev.actions || {}).length > 0) {
    summary.refused = 'no_actions_read';
  } else if (!prev) {
    summary.baseline = true;
    report.baseline = baselineLines(cur);
  } else {
    if (!cur.customerGoals || !cur.campaignConfigs) notes.push('bidding sets not compared: goal tables not read');
    var items = [];
    diffBiddingSets(prev, cur, items);
    diffActions(prev, cur, items);
    diffGoals(prev, cur, items);
    items.sort(function(x, y) {
      return TIER_ORDER[x.tier] - TIER_ORDER[y.tier] || y.exposedCost - x.exposedCost ||
        (x.name < y.name ? -1 : x.name > y.name ? 1 : 0);
    });
    items.forEach(function(it) { summary.tiers[it.tier]++; });
    summary.exposedCost = round2(items.filter(function(it) { return it.tier === 'bidding_set_changed'; })
      .reduce(function(s, it) { return s + it.exposedCost; }, 0));
    report.items = items;
  }

  var t = summary.tiers;
  report.heartbeat = 'Conversion goal watch ' + cur.takenOn + (prev && prev.takenOn ? ' vs ' + prev.takenOn : '') +
    ': ' + nActions + ' conversion actions, ' + smartIds.length + ' Smart Bidding campaigns. ' +
    (summary.refused ? 'REFUSED (' + summary.refused + '). ' :
      summary.baseline ? (input.stored ? 'Baseline saved; ' : 'No Sheet set, nothing saved; ') +
        'changes are reported from the next run. ' :
      t.bidding_set_changed + ' campaigns bid toward a different set (cost ' + summary.exposedCost + '), ' +
      t.bidding_setting_changed + ' bidding-setting changes, ' + t.reporting_change + ' reporting changes, ' +
      t.label_only + ' renamed. ') +
    (emptySets.length ? emptySets.length + ' Smart Bidding campaigns have nothing to bid toward. ' : '') +
    (notes.length ? 'Notes: ' + notes.join('; ') + '. ' : '') + 'Read-only: nothing in the account was changed.';
  return report;
}

function formatReportLines(report, maxRows) {
  var s = report.summary;
  var lines = ['Conversion goal configuration change watch (read-only)', report.heartbeat, ''];
  if (s.refused === 'snapshot_other_account') {
    lines.push('NOTHING COMPARED: the saved snapshot belongs to a different Google Ads account. Point sheetUrl ' +
      'at a Sheet for this account, or clear the goal_snapshot tab to start a new baseline.');
    return lines;
  }
  if (s.refused === 'no_actions_read') {
    lines.push('NOTHING COMPARED: this run read no conversion actions but the snapshot holds some. That is ' +
      'almost always a failed read, not a deleted setup. The snapshot was kept; run again.');
    return lines;
  }
  if (s.emptyBiddingSets.length) {
    lines.push('Smart Bidding campaigns with no conversion action to bid toward: ' + s.emptyBiddingSets.join(', '), '');
  }
  if (s.baseline) {
    lines.push('Baseline: what each Smart Bidding campaign bids toward today (highest cost first).');
    report.baseline.slice(0, maxRows).forEach(function(l) { lines.push('  ' + l); });
    return lines;
  }
  if (!report.items.length) {
    lines.push('No conversion action or goal changed since the last run.');
    return lines;
  }
  report.items.slice(0, maxRows).forEach(function(it) {
    lines.push('[' + it.tier + '] ' + it.object + ' "' + it.name + '" ' + it.field + ': ' + (fmt(it.before) || '(none)') +
      ' -> ' + (fmt(it.after) || '(none)') + (it.exposedCost ? ', campaign cost ' + it.exposedCost : ''));
    if (it.detail) lines.push('    ' + it.detail);
    if (it.tier === 'bidding_setting_changed' && it.campaigns.length) {
      lines.push('    campaigns: ' + it.campaigns.join(', '));
    }
  });
  if (report.items.length > maxRows) {
    lines.push('Omitted ' + (report.items.length - maxRows) + ' lower-priority changes.');
  }
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, stateQueries: stateQueries, buildState: buildState, biddingSet: biddingSet,
    buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
