/**
 * GA4 UTM variant queue
 * Ockhira Daily Automation Lab - 2027-01-02
 *
 * Finds utm_source, utm_medium and utm_campaign values that are spelled more
 * than one way in GA4, adds the split rows back together, and sorts the
 * variants into links to fix now, near-misses to confirm, and old rows that
 * only need grouping in reports.
 *
 * Reads GA4 through the AnalyticsData advanced service, or a pasted table.
 * Writes only the Output and Log tabs. It cannot edit a link, an ad or a
 * GA4 setting. All options live on the Config tab.
 */

var TABS = { CONFIG: 'Config', INPUT: 'Input', OUTPUT: 'Output', LOG: 'Log' };
var TRIGGER_HANDLER = 'runScheduledAudit';
var FIELDS = ['source', 'medium', 'campaign'];
var PAGE_SIZE = 25000;

var CONFIG_DEFAULTS = {
  data_source: 'api',
  ga4_property_id: '',
  dimension_set: 'manual',
  window_days: 28,
  recent_days: 7,
  latest_day_offset: 1,
  min_variant_sessions: 1,
  typo_min_word_length: 6,
  typo_max_share_pct: 20,
  aliases: '',
  keep: '',
  ignore: '',
  max_rows: 50000,
  max_output_rows: 500,
  trigger_hour: 7,
  email_recipient: ''
};

var DIMENSION_SETS = {
  manual: ['sessionManualSource', 'sessionManualMedium', 'sessionManualCampaignName'],
  session: ['sessionSource', 'sessionMedium', 'sessionCampaignName']
};

var COLUMN_ALIASES = {
  source: ['source', 'session source', 'session manual source', 'utm_source'],
  medium: ['medium', 'session medium', 'session manual medium', 'utm_medium'],
  campaign: ['campaign', 'session campaign', 'session manual campaign name', 'session campaign name', 'utm_campaign'],
  source_medium: ['session source / medium', 'source / medium', 'session manual source / medium'],
  sessions: ['sessions'],
  key_events: ['key events', 'key_events', 'conversions'],
  recent_sessions: ['recent sessions', 'recent_sessions']
};

var ACTION_ORDER = ['fix_link', 'check_if_live', 'confirm', 'regroup_only'];
var ACTION_TEXT = {
  fix_link: 'Still arriving. Find the live link or template and correct it.',
  check_if_live: 'No recent sessions column. Check whether the link is still in use.',
  confirm: 'Looks like a misspelling. Confirm it before you treat the two as one.',
  regroup_only: 'No sessions in the recent days. Nothing to fix; group it in reports.'
};

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('UTM variants')
    .addItem('Find split UTM values', 'runAuditNow')
    .addSeparator()
    .addItem('Install the weekly trigger', 'installWeeklyTrigger')
    .addItem('Remove the weekly trigger', 'removeWeeklyTrigger')
    .addToUi();
}

function runAuditNow() { runAudit_(false); }

function runScheduledAudit() { runAudit_(true); }

function runAudit_(scheduled) {
  var ss = SpreadsheetApp.getActive();
  var config = readConfig_(ss);
  var runDate = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var data = config.data_source === 'api' ? fetchFromApi_(config, runDate) : readInput_(ss);
  var result = buildQueue(data, config, runDate);
  writeOutput_(ss, result, config);
  appendLog_(ss, result, scheduled);
  if (config.email_recipient) {
    MailApp.sendEmail(config.email_recipient, 'GA4 UTM variants ' + runDate + ': ' +
      result.summary.by_action.fix_link + ' to fix', renderTextSummary(result));
  }
}

/* --------------------------------------------------------------- reading */

function readConfig_(ss) {
  var sheet = ss.getSheetByName(TABS.CONFIG);
  if (!sheet) throw new Error('Missing the ' + TABS.CONFIG + ' tab.');
  var supplied = {};
  sheet.getDataRange().getValues().forEach(function (row) {
    var key = String(row[0]).trim();
    if (key && key !== 'key' && key !== 'setting') supplied[key] = row[1];
  });
  return normaliseConfig(supplied);
}

function readInput_(ss) {
  var sheet = ss.getSheetByName(TABS.INPUT);
  if (!sheet) throw new Error('Missing the ' + TABS.INPUT + ' tab.');
  return rowsFromTable(sheet.getDataRange().getDisplayValues());
}

function fetchFromApi_(config, runDate) {
  if (typeof AnalyticsData === 'undefined') {
    throw new Error('The AnalyticsData service is not enabled. In the Apps Script editor choose Services and add Google Analytics Data API.');
  }
  var property = 'properties/' + String(config.ga4_property_id).replace(/\D/g, '');
  if (property === 'properties/') throw new Error('Set ga4_property_id on the Config tab (digits only).');
  return collectApiRows(config, runDate, function (request) {
    return AnalyticsData.Properties.runReport(request, property);
  });
}

/** Two reports: the whole window, then the recent days. `run` is injected so the paging can be tested. */
function collectApiRows(config, runDate, run) {
  var win = windowFor(runDate, config);
  var warnings = [];
  function report(start, metrics) {
    var rows = [];
    var total = 0;
    do {
      var response = run({
        dateRanges: [{ startDate: start, endDate: win.end }],
        dimensions: DIMENSION_SETS[config.dimension_set].map(function (name) { return { name: name }; }),
        metrics: metrics.map(function (name) { return { name: name }; }),
        orderBys: [{ desc: true, metric: { metricName: 'sessions' } }],
        limit: PAGE_SIZE,
        offset: rows.length
      });
      total = response.rowCount || 0;
      if (response.metadata && response.metadata.dataLossFromOtherRow) {
        addOnce_(warnings, 'GA4 rolled some values into its (other) row, so a variant may be missing from this run. Shorten window_days.');
      }
      if (response.metadata && response.metadata.subjectToThresholding) {
        addOnce_(warnings, 'GA4 withheld some small rows (thresholding), so a low-traffic variant may be missing.');
      }
      var page = response.rows || [];
      if (!page.length) break;
      rows = rows.concat(page);
    } while (rows.length < total && rows.length < config.max_rows);
    if (rows.length < total) {
      addOnce_(warnings, 'Read the top ' + rows.length + ' of ' + total + ' rows by sessions. Raise max_rows or shorten window_days.');
    }
    return rows;
  }
  function key(row) { return JSON.stringify(row.dimensionValues.map(function (d) { return d.value; })); }

  var recent = {};
  report(win.recent_start, ['sessions']).forEach(function (row) {
    recent[key(row)] = Number(row.metricValues[0].value);
  });
  var rows = report(win.start, ['sessions', 'keyEvents']).map(function (row) {
    return {
      source: row.dimensionValues[0].value,
      medium: row.dimensionValues[1].value,
      campaign: row.dimensionValues[2].value,
      sessions: Number(row.metricValues[0].value),
      key_events: Number(row.metricValues[1].value),
      recent: recent[key(row)] || 0
    };
  });
  return { rows: rows, fields: FIELDS.slice(), has_recent: true, has_key_events: true, skipped_blank: 0, warnings: warnings, window: win };
}

/* ----------------------------------------------------------- pure engine */

function addOnce_(list, text) { if (list.indexOf(text) < 0) list.push(text); }

function normaliseConfig(supplied) {
  var cfg = {};
  Object.keys(CONFIG_DEFAULTS).forEach(function (key) {
    var fallback = CONFIG_DEFAULTS[key];
    var value = supplied && supplied[key] !== undefined && supplied[key] !== '' ? supplied[key] : fallback;
    cfg[key] = typeof fallback === 'number' ? Number(value) : String(value).trim();
    if (typeof fallback === 'number' && !isFinite(cfg[key])) throw new Error('Config ' + key + ' must be a number.');
  });
  if (cfg.data_source !== 'api' && cfg.data_source !== 'input_tab') throw new Error('Config data_source must be api or input_tab.');
  if (!DIMENSION_SETS[cfg.dimension_set]) throw new Error('Config dimension_set must be manual or session.');
  if (cfg.recent_days < 1 || cfg.recent_days >= cfg.window_days) throw new Error('Config recent_days must be at least 1 and shorter than window_days.');
  if (cfg.typo_min_word_length < 4) throw new Error('Config typo_min_word_length must be at least 4.');
  cfg.alias_map = {};
  cfg.keep_map = {};
  cfg.ignore_map = {};
  entries_(cfg.aliases).forEach(function (entry) {
    var p = scoped_(entry, 'aliases');
    var pair = p.value.split('=');
    if (pair.length !== 2 || !pair[0].trim() || !pair[1].trim()) throw new Error('Config aliases needs entries like source:fb=facebook. Got "' + entry + '".');
    cfg.alias_map[p.field + ':' + foldKey(pair[0])] = foldKey(pair[1]);
  });
  entries_(cfg.keep).forEach(function (entry) {
    var p = scoped_(entry, 'keep');
    cfg.keep_map[p.field + ':' + foldKey(p.value)] = p.value;
  });
  entries_(cfg.ignore).forEach(function (entry) {
    var p = scoped_(entry, 'ignore');
    cfg.ignore_map[p.field + ':' + p.value] = true;
  });
  return cfg;
}

function entries_(text) {
  return String(text).split(/[,\n]/).map(function (s) { return s.trim(); }).filter(String);
}

function scoped_(entry, setting) {
  var at = entry.indexOf(':');
  var field = at < 0 ? '' : entry.slice(0, at).trim().toLowerCase();
  if (FIELDS.indexOf(field) < 0) throw new Error('Config ' + setting + ' entries start with source:, medium: or campaign:. Got "' + entry + '".');
  return { field: field, value: entry.slice(at + 1).trim() };
}

function addDays_(iso, n) {
  return new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}

function windowFor(runDate, config) {
  var end = addDays_(runDate, -config.latest_day_offset);
  return { start: addDays_(end, 1 - config.window_days), recent_start: addDays_(end, 1 - config.recent_days), end: end };
}

/** Words of a value: lower case, with spaces, %20, +, hyphens, underscores and dots all treated as breaks. */
function words(value) {
  return String(value).toLowerCase().replace(/%20/g, ' ').split(/[\s+_.\-]+/).filter(String);
}

/** Two values with the same key are one name. A break between two digits is kept: 2026-01 is not 202601. */
function foldKey(value) {
  return words(value).reduce(function (key, word) {
    return key + (/\d$/.test(key) && /^\d/.test(word) ? '-' : '') + word;
  }, '');
}

function isPlaceholder(value) {
  return /\{[^}]*\}|%7b.*%7d/i.test(value) || /^\[[^\]]+\]$/.test(value);
}

/** GA4's own labels, such as (not set), (direct) and (other), are not tags. */
function isSystemValue(value) {
  return value === '' || /^\(.*\)$/.test(value);
}

/** One insertion, deletion, substitution or swap of neighbours. */
function oneEditApart(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  var i = 0;
  while (i < a.length && a.charAt(i) === b.charAt(i)) i++;
  if (a.length === b.length) {
    return a.slice(i + 1) === b.slice(i + 1) ||
      (a.charAt(i) === b.charAt(i + 1) && a.charAt(i + 1) === b.charAt(i) && a.slice(i + 2) === b.slice(i + 2));
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/** Exactly one word differs, by one edit, and that word is long, has no digits and keeps its first letter. */
function looksLikeTypo(wordsA, wordsB, minLength) {
  if (wordsA.length !== wordsB.length) return false;
  var diff = -1;
  for (var i = 0; i < wordsA.length; i++) {
    if (wordsA[i] !== wordsB[i]) {
      if (diff >= 0) return false;
      diff = i;
    }
  }
  if (diff < 0) return false;
  var a = wordsA[diff];
  var b = wordsB[diff];
  return Math.min(a.length, b.length) >= minLength && !/\d/.test(a + b) && a.charAt(0) === b.charAt(0) && oneEditApart(a, b);
}

function rowsFromTable(table) {
  var header = -1;
  var idx = {};
  for (var r = 0; r < table.length && header < 0; r++) {
    var cells = table[r].map(function (c) { return String(c).trim().toLowerCase(); });
    var found = {};
    Object.keys(COLUMN_ALIASES).forEach(function (name) {
      for (var a = 0; a < COLUMN_ALIASES[name].length && found[name] === undefined; a++) {
        var at = cells.indexOf(COLUMN_ALIASES[name][a]);
        if (at >= 0) found[name] = at;
      }
    });
    if (found.sessions !== undefined && (found.source !== undefined || found.medium !== undefined ||
        found.campaign !== undefined || found.source_medium !== undefined)) {
      header = r;
      idx = found;
    }
  }
  if (header < 0) throw new Error('No header row found. The Input tab needs a Sessions column and at least one of Session source, Session medium or Session campaign.');
  var paired = idx.source_medium !== undefined;
  var fields = FIELDS.filter(function (f) { return idx[f] !== undefined || (paired && f !== 'campaign'); });
  var out = { rows: [], fields: fields, has_recent: idx.recent_sessions !== undefined, has_key_events: idx.key_events !== undefined, skipped_blank: 0, warnings: [], window: null };
  function number(row, name, r) {
    if (idx[name] === undefined) return 0;
    var text = String(row[idx[name]]).replace(/,/g, '').trim();
    var n = Number(text);
    if (text === '' || !isFinite(n) || n < 0) throw new Error('Input row ' + (r + 1) + ': ' + name + ' is not a number ("' + row[idx[name]] + '").');
    return n;
  }
  for (var i = header + 1; i < table.length; i++) {
    var row = table[i];
    var rec = { source: '', medium: '', campaign: '' };
    if (paired) {
      var pair = String(row[idx.source_medium]).split(' / ');
      rec.source = pair[0].trim();
      rec.medium = pair.slice(1).join(' / ').trim();
    }
    fields.forEach(function (f) { if (idx[f] !== undefined) rec[f] = String(row[idx[f]]).trim(); });
    if (!rec.source && !rec.medium && !rec.campaign) { // blank line or GA4's totals row
      if (row.some(function (c) { return String(c).trim() !== ''; })) out.skipped_blank++;
      continue;
    }
    rec.sessions = number(row, 'sessions', i);
    rec.key_events = number(row, 'key_events', i);
    rec.recent = number(row, 'recent_sessions', i);
    out.rows.push(rec);
  }
  if (!out.rows.length) throw new Error('The Input tab has headers but no data rows.');
  return out;
}

function compare_(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

function bySessions_(a, b) { return b.sessions - a.sessions || compare_(a.value, b.value); }

function round1_(n) { return Math.round(n * 10) / 10; }

/** Every distinct value of one field, with totals and the tags it most often travels with. */
function collectValues_(rows, field) {
  var map = Object.create(null);
  var system = 0;
  rows.forEach(function (row) {
    var value = row[field];
    if (isSystemValue(value)) { system += row.sessions; return; }
    var v = map[value] || (map[value] = { value: value, sessions: 0, key_events: 0, recent: 0, mates: Object.create(null) });
    v.sessions += row.sessions;
    v.key_events += row.key_events;
    v.recent += row.recent;
    var mate = FIELDS.filter(function (f) { return f !== field && !isSystemValue(row[f]); })
      .map(function (f) { return row[f]; }).join(' / ');
    if (mate) v.mates[mate] = (v.mates[mate] || 0) + (row.recent * 1e6 + row.sessions);
  });
  var values = Object.keys(map).map(function (k) {
    var v = map[k];
    v.seen_with = Object.keys(v.mates).sort(function (a, b) { return v.mates[b] - v.mates[a] || compare_(a, b); })[0] || '';
    delete v.mates;
    return v;
  }).sort(bySessions_);
  return { values: values, system_sessions: system };
}

function variantKind_(value, main, aliased) {
  if (aliased) return 'alias';
  return value.toLowerCase() === main.toLowerCase() ? 'case' : 'separator';
}

function actionFor_(v, hasRecent) {
  if (!hasRecent) return 'check_if_live';
  return v.recent > 0 ? 'fix_link' : 'regroup_only';
}

function auditField_(data, field, config) {
  var collected = collectValues_(data.rows, field);
  var placeholders = [];
  var named = [];
  collected.values.forEach(function (v) { (isPlaceholder(v.value) ? placeholders : named).push(v); });
  named.forEach(function (v, i) { v.rank = i + 1; });

  var groups = Object.create(null);
  named.forEach(function (v) {
    var own = foldKey(v.value) || v.value;
    var alias = config.alias_map[field + ':' + own];
    v.aliased = Boolean(alias) && alias !== own;
    var key = alias || own;
    (groups[key] || (groups[key] = { key: key, members: [] })).members.push(v);
  });
  var list = Object.keys(groups).map(function (key) {
    var g = groups[key];
    var kept = config.keep_map[field + ':' + key];
    var main = g.members.filter(function (m) { return !m.aliased; })[0] || g.members[0]; // members are already sorted by sessions
    g.main = main;
    g.value = kept || (main.aliased ? key : main.value);
    g.sessions = 0;
    g.key_events = 0;
    g.members.forEach(function (m) { g.sessions += m.sessions; g.key_events += m.key_events; });
    return g;
  }).sort(bySessions_);
  list.forEach(function (g, i) { g.rank = i + 1; });

  var findings = [];
  function add(kind, v, target, action) {
    if (v.sessions < config.min_variant_sessions || config.ignore_map[field + ':' + v.value]) return;
    findings.push({ field: field, value: v.value, kind: kind, use_instead: target, action: action,
      sessions: v.sessions, recent_sessions: data.has_recent ? v.recent : null, seen_with: v.seen_with });
  }
  placeholders.forEach(function (v) { add('unfilled_placeholder', v, '', actionFor_(v, data.has_recent)); });

  var merged = [];
  list.forEach(function (g) {
    g.members.forEach(function (m) {
      if (m.value !== g.value) add(variantKind_(m.value, g.value, m.aliased), m, g.value, actionFor_(m, data.has_recent));
    });
    if (g.members.length > 1) {
      var top = g.members[0];
      merged.push({ field: field, name: g.value, spellings: g.members.length, top_row_sessions: top.sessions, merged_sessions: g.sessions,
        hidden_pct: g.sessions ? round1_((1 - top.sessions / g.sessions) * 100) : 0,
        top_row_key_events: round1_(top.key_events), merged_key_events: round1_(g.key_events), rank_shown: top.rank, rank_merged: g.rank });
    }
  });

  // Near-misses: index each group by its words with one letter removed, then test only groups that share an entry.
  var index = Object.create(null);
  list.forEach(function (g) {
    g.words = words(g.main.value);
    g.signatures = {};
    g.words.forEach(function (word, i) {
      if (word.length < config.typo_min_word_length - 1 || /\d/.test(word)) return;
      for (var c = -1; c < word.length; c++) {
        var copy = g.words.slice();
        copy[i] = (c < 0 ? word : word.slice(0, c) + word.slice(c + 1)) + '*';
        g.signatures[copy.join(' ')] = true;
      }
    });
    Object.keys(g.signatures).forEach(function (s) { (index[s] || (index[s] = [])).push(g); });
  });
  list.forEach(function (g) {
    var best = null;
    Object.keys(g.signatures).forEach(function (s) {
      index[s].forEach(function (other) {
        if (other.rank < g.rank && (!best || other.rank < best.rank) && g.sessions <= other.sessions * config.typo_max_share_pct / 100 &&
            looksLikeTypo(g.words, other.words, config.typo_min_word_length)) best = other;
      });
    });
    if (best) add('possible_typo', { value: g.value, sessions: g.sessions, recent: g.members.reduce(function (a, m) { return a + m.recent; }, 0), seen_with: g.main.seen_with }, best.value, 'confirm');
  });

  return { field: field, distinct_values: named.length, names_after_merge: list.length, system_sessions: collected.system_sessions, findings: findings, merged: merged };
}

function buildQueue(data, config, runDate) {
  var audits = data.fields.map(function (f) { return auditField_(data, f, config); });
  var findings = [];
  var merged = [];
  var fields = {};
  audits.forEach(function (a) {
    findings = findings.concat(a.findings);
    merged = merged.concat(a.merged);
    fields[a.field] = { distinct_values: a.distinct_values, names_after_merge: a.names_after_merge };
  });
  findings.sort(function (a, b) {
    return ACTION_ORDER.indexOf(a.action) - ACTION_ORDER.indexOf(b.action) ||
      (b.recent_sessions || 0) - (a.recent_sessions || 0) || b.sessions - a.sessions ||
      FIELDS.indexOf(a.field) - FIELDS.indexOf(b.field) || compare_(a.value, b.value);
  });
  merged.sort(function (a, b) {
    return (b.merged_sessions - b.top_row_sessions) - (a.merged_sessions - a.top_row_sessions) ||
      FIELDS.indexOf(a.field) - FIELDS.indexOf(b.field) || compare_(a.name, b.name);
  });
  var byAction = {};
  ACTION_ORDER.forEach(function (a) { byAction[a] = 0; });
  findings.forEach(function (f) { byAction[f.action]++; });
  var warnings = data.warnings.slice();
  if (!data.rows.length) warnings.push('GA4 returned no rows. Check the property ID, the access of the account running the script, and dimension_set.');
  else if (data.fields.every(function (f) { return fields[f].distinct_values === 0; })) warnings.push('No tagged values found: every row carried a GA4 label such as (not set).');
  if (!data.has_recent) warnings.push('No Recent sessions column, so live links and old ones cannot be told apart.');
  if (!data.has_key_events) warnings.push('No Key events column; key event totals read 0.');
  return {
    summary: {
      run_date: runDate, window: data.window, rows_read: data.rows.length,
      sessions_read: data.rows.reduce(function (a, r) { return a + r.sessions; }, 0),
      blank_rows_skipped: data.skipped_blank, fields: fields, names_split: merged.length, variants: findings.length,
      by_action: byAction, warnings: warnings,
      heartbeat: 'UTM variants ' + runDate + ': ' + data.rows.length + ' rows read, ' + merged.length + ' names split, ' +
        byAction.fix_link + ' links to fix, ' + byAction.check_if_live + ' to check, ' + byAction.confirm + ' to confirm, ' + byAction.regroup_only + ' to regroup only.'
    },
    findings: findings,
    merged: merged
  };
}

/* ---------------------------------------------------------------- output */

/** Anyone can type anything into a UTM, so text that could run as a formula is written as text. */
function safeCell(v) {
  if (v === null || v === undefined) return '';
  return typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
}

function outputBlocks(result, config) {
  var s = result.summary;
  var cap = config.max_output_rows;
  var blocks = [
    [['GA4 UTM variant queue', s.run_date], ['Heartbeat', s.heartbeat],
      ['Window', s.window ? s.window.start + ' to ' + s.window.end + ', recent from ' + s.window.recent_start : 'pasted table'],
      ['Rows shown', Math.min(cap, result.findings.length) + ' of ' + result.findings.length],
      ['Warnings', s.warnings.length ? s.warnings.join(' | ') : 'none']],
    [['Action', 'Field', 'Value in GA4', 'Use instead', 'Kind', 'Recent sessions', 'Sessions', 'Seen with', 'What to do']]
      .concat(result.findings.slice(0, cap).map(function (f) {
        return [f.action, f.field, f.value, f.use_instead, f.kind, f.recent_sessions, f.sessions, f.seen_with, ACTION_TEXT[f.action]];
      })),
    [['Field', 'Name', 'Spellings', 'Largest row', 'Merged sessions', 'Hidden %', 'Key events, largest row', 'Key events, merged', 'Rank shown', 'Rank merged']]
      .concat(result.merged.slice(0, cap).map(function (m) {
        return [m.field, m.name, m.spellings, m.top_row_sessions, m.merged_sessions, m.hidden_pct, m.top_row_key_events, m.merged_key_events, m.rank_shown, m.rank_merged];
      }))
  ];
  return blocks.map(function (b) { return b.map(function (r) { return r.map(safeCell); }); });
}

function writeOutput_(ss, result, config) {
  var sheet = ss.getSheetByName(TABS.OUTPUT) || ss.insertSheet(TABS.OUTPUT);
  sheet.clear();
  var row = 1;
  outputBlocks(result, config).forEach(function (block) {
    sheet.getRange(row, 1, block.length, block[0].length).setValues(block);
    row += block.length + 1;
  });
}

function appendLog_(ss, result, scheduled) {
  var sheet = ss.getSheetByName(TABS.LOG) || ss.insertSheet(TABS.LOG);
  if (sheet.getLastRow() === 0) sheet.appendRow(['Run date', 'Trigger', 'Heartbeat']);
  sheet.appendRow([result.summary.run_date, scheduled ? 'scheduled' : 'manual', result.summary.heartbeat]);
}

function renderTextSummary(result) {
  var lines = [result.summary.heartbeat, ''];
  result.findings.filter(function (f) { return f.action === 'fix_link'; }).slice(0, 10).forEach(function (f) {
    lines.push('Fix ' + f.field + ' "' + f.value + '"' + (f.use_instead ? ' -> "' + f.use_instead + '"' : ' (unfilled placeholder)') +
      ', ' + f.recent_sessions + ' recent sessions, seen with ' + (f.seen_with || 'no other tag'));
  });
  result.summary.warnings.forEach(function (w) { lines.push('Warning: ' + w); });
  lines.push('', 'The full list is on the Output tab. Nothing in GA4 or in any link was changed.');
  return lines.join('\n');
}

/* --------------------------------------------------------------- trigger */

function installWeeklyTrigger() {
  removeWeeklyTrigger();
  var config = readConfig_(SpreadsheetApp.getActive());
  if (config.data_source !== 'api') throw new Error('The weekly trigger needs data_source set to api: a pasted table does not refresh itself.');
  ScriptApp.newTrigger(TRIGGER_HANDLER).timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(config.trigger_hour).create();
}

function removeWeeklyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === TRIGGER_HANDLER) ScriptApp.deleteTrigger(t);
  });
}

if (typeof module !== 'undefined') {
  module.exports = { normaliseConfig: normaliseConfig, windowFor: windowFor, foldKey: foldKey, words: words, isPlaceholder: isPlaceholder,
    oneEditApart: oneEditApart, looksLikeTypo: looksLikeTypo, rowsFromTable: rowsFromTable, collectApiRows: collectApiRows,
    buildQueue: buildQueue, outputBlocks: outputBlocks, safeCell: safeCell, renderTextSummary: renderTextSummary, CONFIG_DEFAULTS: CONFIG_DEFAULTS };
}
