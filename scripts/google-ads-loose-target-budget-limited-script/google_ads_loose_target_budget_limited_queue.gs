/**
 * Google Ads loose-target queue for budget-limited campaigns
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Since 17 August 2026, Target CPA and Target ROAS campaigns that are limited
 * by budget bid toward the target you set rather than the better figure they
 * were achieving. Google's own example: a $10 Target CPA campaign achieving a
 * $5 CPA moves toward $10 unless the target is lowered. This script lists every
 * enabled campaign with a target-based bid strategy (campaign-level or
 * portfolio), checks whether it is limited by budget, and compares its actual
 * CPA or ROAS with the target over a window and the window before it.
 *
 * The decision it supports: lower the target to hold current efficiency, or
 * accept the drift and fund the campaign. It never changes a target, a budget
 * or a bid strategy.
 *
 * Preview covers every AdsApp call below, but email still sends and the Sheet
 * still writes during a preview if CONFIG.emailAddress or CONFIG.sheetUrl are
 * set, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing qualified.
 */

var CONFIG = {
  windowDays: 30,
  endOffsetDays: 3,                // Window ends this many days ago, so recent conversions have time to arrive. Raise to your conversion lag.
  minConversions: 30,              // Fewer conversions than this in the window = insufficient_data, never judged.
  slackPct: 20,                    // "Loose": actual CPA at least this % under target, or actual ROAS at least this % over target.
  missPct: 10,                     // "Behind": actual CPA this % over target, or ROAS this % under.
  driftPct: 10,                    // Flag a budget-limited loose campaign as drifting when CPA rose (ROAS fell) this % versus the prior window.
  minSearchBudgetLostIsPct: 10,    // Search campaigns also count as budget-limited above this Search lost IS (budget), even without the status reason.
  maxRowsToLog: 100,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

var FIRST_CHECKS = 'Before acting: check the window covers a normal period (no sale, outage or tracking change), and that the conversion actions ' +
  'the bid strategy optimises toward are the ones counted here. Two choices sit with you for each loose_and_limited row: lower the target toward the ' +
  'actual figure shown to hold today\'s efficiency, or keep it and accept higher CPA (lower ROAS) for more volume, ideally with more budget. ' +
  'Ad group-level targets are not read. This report changes nothing.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var windows = computeWindows(todayYmd, CONFIG);

  var campaigns = runSearch(campaignSettingsQuery()).map(mapCampaignRow);
  var portfolios = runSearch(portfolioQuery()).map(mapPortfolioRow);
  var current = runSearch(metricsQuery(windows.current)).map(mapMetricsRow);
  var prior = runSearch(metricsQuery(windows.prior)).map(mapMetricsRow);
  var lostIs = runSearch(searchLostIsQuery(windows.current)).map(mapLostIsRow);

  var report = buildReport(campaigns, portfolios, current, prior, lostIs, windows, CONFIG);
  logReport(report);
  if (CONFIG.emailAddress) {
    sendEmail(report, CONFIG.emailAddress, AdsApp.currentAccount().getName());
  }
  if (CONFIG.sheetUrl) {
    writeToSheet(report, CONFIG.sheetUrl);
  }
}

// ---------------------------------------------------------------------------
// AdsApp / MailApp / SpreadsheetApp boundary. Thin on purpose.
// ---------------------------------------------------------------------------

function campaignSettingsQuery() {
  return [
    'SELECT campaign.id, campaign.name, campaign.advertising_channel_type,',
    'campaign.bidding_strategy_type, campaign.bidding_strategy,',
    'campaign.target_cpa.target_cpa_micros, campaign.target_roas.target_roas,',
    'campaign.maximize_conversions.target_cpa_micros, campaign.maximize_conversion_value.target_roas,',
    'campaign.primary_status, campaign.primary_status_reasons',
    'FROM campaign',
    "WHERE campaign.status = 'ENABLED'",
  ].join(' ');
}

function portfolioQuery() {
  return [
    'SELECT bidding_strategy.resource_name, bidding_strategy.name, bidding_strategy.type,',
    'bidding_strategy.target_cpa.target_cpa_micros, bidding_strategy.target_roas.target_roas,',
    'bidding_strategy.maximize_conversions.target_cpa_micros, bidding_strategy.maximize_conversion_value.target_roas',
    'FROM bidding_strategy',
  ].join(' ');
}

function metricsQuery(window) {
  return [
    'SELECT campaign.id, metrics.cost_micros, metrics.conversions, metrics.conversions_value',
    'FROM campaign',
    "WHERE campaign.status = 'ENABLED'",
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
}

function searchLostIsQuery(window) {
  return [
    'SELECT campaign.id, metrics.search_budget_lost_impression_share',
    'FROM campaign',
    "WHERE campaign.status = 'ENABLED'",
    "AND campaign.advertising_channel_type = 'SEARCH'",
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
}

function runSearch(query) {
  var rows = [];
  var iterator = AdsApp.search(query);
  while (iterator.hasNext()) {
    rows.push(iterator.next());
  }
  return rows;
}

function logReport(report) {
  formatReportLines(report, CONFIG.maxRowsToLog).forEach(function(line) {
    Logger.log(line);
  });
}

function sendEmail(report, address, accountName) {
  var n = report.summary.looseAndLimited;
  var subject = 'Loose targets on budget-limited campaigns: ' + n + ' to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'tier', 'campaign', 'channel', 'strategy', 'targetSource', 'metric', 'target', 'actual', 'gapPct',
    'priorActual', 'changePct', 'drifting', 'budgetLimited', 'budgetSignal', 'conversions', 'cost',
  ];
  var body = report.rows.map(function(r) {
    return [
      r.tier, r.campaignName, r.channel, r.strategy, r.targetSource, r.metric, r.target, r.actual, r.gapPct,
      r.priorActual, r.changePct, r.drifting, r.budgetLimited, r.budgetSignal, r.conversions, r.cost,
    ];
  });
  var values = [['Heartbeat', report.heartbeat].concat(new Array(headers.length - 2).fill(''))]
    .concat([headers])
    .concat(body);
  sheet.getRange(1, 1, values.length, headers.length).setValues(values);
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

/** Current window ends endOffsetDays ago; prior window is the same length immediately before it. */
function computeWindows(todayYmd, config) {
  var end = addDaysYmd(todayYmd, -config.endOffsetDays);
  var start = addDaysYmd(end, -(config.windowDays - 1));
  var priorEnd = addDaysYmd(start, -1);
  return {
    current: { start: start, end: end },
    prior: { start: addDaysYmd(priorEnd, -(config.windowDays - 1)), end: priorEnd },
  };
}

function num(v) { return v === undefined || v === null || v === '' ? null : Number(v); }

function mapCampaignRow(row) {
  var c = row.campaign || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '', channel: c.advertisingChannelType || '',
    strategyType: c.biddingStrategyType || '', portfolio: c.biddingStrategy || '',
    targetCpaMicros: num((c.targetCpa || {}).targetCpaMicros),
    targetRoas: num((c.targetRoas || {}).targetRoas),
    maxConvTargetCpaMicros: num((c.maximizeConversions || {}).targetCpaMicros),
    maxValueTargetRoas: num((c.maximizeConversionValue || {}).targetRoas),
    primaryStatus: c.primaryStatus || '', primaryStatusReasons: c.primaryStatusReasons || [],
  };
}

function mapPortfolioRow(row) {
  var b = row.biddingStrategy || {};
  return {
    resourceName: b.resourceName || '', name: b.name || '', type: b.type || '',
    targetCpaMicros: num((b.targetCpa || {}).targetCpaMicros),
    targetRoas: num((b.targetRoas || {}).targetRoas),
    maxConvTargetCpaMicros: num((b.maximizeConversions || {}).targetCpaMicros),
    maxValueTargetRoas: num((b.maximizeConversionValue || {}).targetRoas),
  };
}

function mapMetricsRow(row) {
  var c = row.campaign || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), costMicros: Number(m.costMicros || 0),
    conversions: Number(m.conversions || 0), value: Number(m.conversionsValue || 0),
  };
}

function mapLostIsRow(row) {
  var c = row.campaign || {};
  var m = row.metrics || {};
  return { campaignId: String(c.id), lostIs: num(m.searchBudgetLostImpressionShare) };
}

function round1(value) { return Math.round(value * 10) / 10; }
function round2(value) { return Math.round(value * 100) / 100; }

/** Pick the first declared target from a campaign or portfolio row. Returns {metric, value} or null. */
function pickTarget(src) {
  var cpa = src.targetCpaMicros != null && src.targetCpaMicros > 0 ? src.targetCpaMicros :
    (src.maxConvTargetCpaMicros != null && src.maxConvTargetCpaMicros > 0 ? src.maxConvTargetCpaMicros : null);
  if (cpa !== null) return { metric: 'CPA', value: cpa / 1e6 };
  var roas = src.targetRoas != null && src.targetRoas > 0 ? src.targetRoas :
    (src.maxValueTargetRoas != null && src.maxValueTargetRoas > 0 ? src.maxValueTargetRoas : null);
  if (roas !== null) return { metric: 'ROAS', value: roas };
  return null;
}

function sumByCampaign(rows) {
  var out = {};
  rows.forEach(function(r) {
    var t = out[r.campaignId] || (out[r.campaignId] = { costMicros: 0, conversions: 0, value: 0 });
    t.costMicros += r.costMicros; t.conversions += r.conversions; t.value += r.value;
  });
  return out;
}

function actualFor(metric, t) {
  if (!t) return null;
  if (metric === 'CPA') return t.conversions > 0 ? (t.costMicros / 1e6) / t.conversions : null;
  return t.costMicros > 0 ? t.value / (t.costMicros / 1e6) : null;
}

/**
 * Signed gap in the "looser than needed" direction. Positive = actual beats target.
 * CPA: (target - actual) / target. ROAS: (actual - target) / target.
 */
function slackPct(metric, target, actual) {
  if (actual === null) return null;
  return metric === 'CPA' ? 100 * (target - actual) / target : 100 * (actual - target) / target;
}

var TIER_ORDER = ['loose_and_limited', 'behind_and_limited', 'loose_not_limited', 'limited_on_target', 'on_target', 'behind_target', 'insufficient_data', 'target_unread'];

function buildReport(campaigns, portfolios, currentRows, priorRows, lostIsRows, windows, config) {
  var pf = {};
  portfolios.forEach(function(p) { pf[p.resourceName] = p; });
  var cur = sumByCampaign(currentRows);
  var pri = sumByCampaign(priorRows);
  var lost = {};
  lostIsRows.forEach(function(r) { if (r.lostIs !== null) lost[r.campaignId] = r.lostIs; });

  var counts = { campaignsRead: campaigns.length, noTarget: 0, judged: 0 };
  var rows = [];
  campaigns.slice().sort(function(a, b) { return a.campaignId.localeCompare(b.campaignId); }).forEach(function(c) {
    var target = pickTarget(c);
    var targetSource = 'campaign';
    var portfolioName = '';
    if (!target && c.portfolio) {
      var p = pf[c.portfolio];
      if (p) { target = pickTarget(p); targetSource = 'portfolio'; portfolioName = p.name; }
      else {
        rows.push(baseRow(c, 'target_unread', 'portfolio', '', null, null, cur[c.campaignId], lost));
        return;
      }
    }
    if (!target) { counts.noTarget++; return; }

    var t = cur[c.campaignId];
    var reasonLimited = c.primaryStatusReasons.indexOf('BUDGET_CONSTRAINED') !== -1;
    var lostIs = lost.hasOwnProperty(c.campaignId) ? lost[c.campaignId] : null;
    var isLimited = reasonLimited || (lostIs !== null && 100 * lostIs >= config.minSearchBudgetLostIsPct);
    var row = baseRow(c, '', targetSource, portfolioName, target, isLimited, t, lost);
    row.budgetSignal = reasonLimited ? 'status: BUDGET_CONSTRAINED' :
      (isLimited ? 'search lost IS (budget) ' + round1(100 * lostIs) + '%' : (lostIs !== null ? 'search lost IS (budget) ' + round1(100 * lostIs) + '%' : 'none'));

    var conv = t ? t.conversions : 0;
    if (conv < config.minConversions) { row.tier = 'insufficient_data'; rows.push(row); return; }
    counts.judged++;
    var actual = actualFor(target.metric, t);
    var gap = slackPct(target.metric, target.value, actual);
    var priorActual = actualFor(target.metric, pri[c.campaignId]);
    var priorConv = pri[c.campaignId] ? pri[c.campaignId].conversions : 0;
    var change = null;
    if (priorActual !== null && actual !== null && priorConv >= config.minConversions) {
      change = 100 * (actual - priorActual) / priorActual;
    }
    // Drifting = moving toward a looser target: CPA rising, or ROAS falling.
    var worsening = change !== null && (target.metric === 'CPA' ? change >= config.driftPct : change <= -config.driftPct);

    var loose = gap !== null && gap >= config.slackPct;
    var behind = gap !== null && gap <= -config.missPct;
    if (loose && isLimited) row.tier = 'loose_and_limited';
    else if (behind && isLimited) row.tier = 'behind_and_limited';
    else if (loose) row.tier = 'loose_not_limited';
    else if (isLimited && !behind) row.tier = 'limited_on_target';
    else if (behind) row.tier = 'behind_target';
    else row.tier = 'on_target';

    row.actual = actual === null ? '' : round2(actual);
    row.gapPct = gap === null ? '' : round1(gap);
    row.priorActual = priorActual === null || priorConv < config.minConversions ? '' : round2(priorActual);
    row.changePct = change === null ? '' : round1(change);
    row.drifting = row.tier === 'loose_and_limited' && worsening;
    rows.push(row);
  });

  rows.sort(function(a, b) {
    var ta = TIER_ORDER.indexOf(a.tier), tb = TIER_ORDER.indexOf(b.tier);
    if (ta !== tb) return ta - tb;
    if (a.drifting !== b.drifting) return a.drifting ? -1 : 1;
    return (b.cost - a.cost) || a.campaignId.localeCompare(b.campaignId);
  });

  var byTier = {};
  TIER_ORDER.forEach(function(k) { byTier[k] = 0; });
  rows.forEach(function(r) { byTier[r.tier]++; });
  var looseCost = 0;
  rows.forEach(function(r) { if (r.tier === 'loose_and_limited') looseCost += r.cost; });
  var summary = {
    campaignsRead: counts.campaignsRead, withoutTarget: counts.noTarget, targetCampaigns: rows.length,
    judged: counts.judged, looseAndLimited: byTier.loose_and_limited,
    drifting: rows.filter(function(r) { return r.drifting; }).length,
    costInLooseAndLimited: round2(looseCost), byTier: byTier,
  };
  var heartbeat = 'Ran ' + windows.current.start + '..' + windows.current.end + ' (prior ' + windows.prior.start + '..' +
    windows.prior.end + '). ' + summary.campaignsRead + ' enabled campaigns read, ' + summary.targetCampaigns +
    ' on a target-based strategy, ' + summary.judged + ' with enough conversions to judge, ' + summary.looseAndLimited +
    ' loose and budget-limited (' + summary.drifting + ' already drifting, cost ' + summary.costInLooseAndLimited +
    '). Read-only: nothing was changed.';
  return { windows: windows, summary: summary, heartbeat: heartbeat, rows: rows };
}

function baseRow(c, tier, targetSource, portfolioName, target, isLimited, t, lost) {
  return {
    tier: tier, campaignId: c.campaignId, campaignName: c.campaignName, channel: c.channel,
    strategy: c.strategyType + (portfolioName ? ' (portfolio: ' + portfolioName + ')' : ''),
    targetSource: targetSource, metric: target ? target.metric : '', target: target ? round2(target.value) : '',
    actual: '', gapPct: '', priorActual: '', changePct: '', drifting: false,
    budgetLimited: isLimited === null ? '' : isLimited, budgetSignal: '',
    conversions: t ? round2(t.conversions) : 0, cost: t ? round2(t.costMicros / 1e6) : 0,
  };
}

var TIER_TEXT = {
  loose_and_limited: 'Loose target, limited by budget: Google may now bid toward the target, not the figure achieved',
  behind_and_limited: 'Limited by budget and behind target: the target is not being met even with spend capped',
  loose_not_limited: 'Loose target, not budget-limited today: exposed if budget becomes the limit',
  limited_on_target: 'Limited by budget, close to target: a budget question, not a target question',
  on_target: 'Close to target', behind_target: 'Behind target, not budget-limited',
  insufficient_data: 'Too few conversions in the window to judge',
  target_unread: 'Portfolio strategy not readable from this account (often a manager-account portfolio)',
};

function formatReportLines(report, maxRows) {
  var lines = ['Loose-target queue for budget-limited campaigns (read-only)', report.heartbeat, ''];
  if (!report.rows.length) {
    lines.push('No enabled campaign uses a Target CPA or Target ROAS (campaign or portfolio). Nothing to compare.');
    return lines;
  }
  if (!report.summary.looseAndLimited) {
    lines.push('No budget-limited campaign has a target looser than its actual result this run.');
  }
  var shown = 0;
  var lastTier = '';
  report.rows.forEach(function(r) {
    if (shown >= maxRows) return;
    if (r.tier === 'on_target') return; // counted in the heartbeat, not listed
    if (r.tier !== lastTier) { lines.push('', '== ' + r.tier + ': ' + TIER_TEXT[r.tier]); lastTier = r.tier; }
    shown++;
    var head = '[' + r.tier + (r.drifting ? ', drifting' : '') + '] ' + r.campaignName + ' | ' + r.channel + ' | ' + r.strategy;
    if (r.tier === 'target_unread' || r.tier === 'insufficient_data') {
      lines.push(head + ' | ' + r.conversions + ' conv, cost ' + r.cost + (r.metric ? ' | target ' + r.metric + ' ' + r.target : ''));
      return;
    }
    var change = r.changePct === '' ? 'no comparable prior window' :
      'prior ' + r.priorActual + ' (' + (r.changePct >= 0 ? '+' : '') + r.changePct + '%)';
    lines.push(head + ' | target ' + r.metric + ' ' + r.target + ', actual ' + r.actual + ' (' +
      (r.gapPct >= 0 ? r.gapPct + '% better than target' : (-r.gapPct) + '% worse than target') + '), ' + change +
      ' | ' + r.conversions + ' conv, cost ' + r.cost + ' | budget: ' + r.budgetSignal);
  });
  var listable = report.rows.filter(function(r) { return r.tier !== 'on_target'; }).length;
  if (listable > shown) lines.push('Omitted ' + (listable - shown) + ' rows.');
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, computeWindows: computeWindows, mapCampaignRow: mapCampaignRow, mapPortfolioRow: mapPortfolioRow,
    mapMetricsRow: mapMetricsRow, mapLostIsRow: mapLostIsRow, pickTarget: pickTarget, slackPct: slackPct,
    campaignSettingsQuery: campaignSettingsQuery, portfolioQuery: portfolioQuery, metricsQuery: metricsQuery,
    searchLostIsQuery: searchLostIsQuery, buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
