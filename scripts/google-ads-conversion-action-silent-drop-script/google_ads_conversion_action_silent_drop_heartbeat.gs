/**
 * Google Ads conversion-action silent-drop heartbeat
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * A conversion action that stops recording does not raise an alarm in the
 * account. Smart Bidding keeps bidding on the missing signal, and the status
 * column can take days to change. This script compares every enabled
 * conversion action's most recent complete days with the same weekday over the
 * previous four weeks, counted by conversion date, and lists the actions that
 * went silent, dropped sharply, or spiked (a common sign of a tag firing twice).
 *
 * Imported actions (offline uploads, GA4 imports, CRM and store sales) arrive
 * late, so they are judged on days further back (importedEndOffsetDays).
 * Account clicks are read for context: when clicks fell as hard as
 * conversions, the row is labelled traffic_drop rather than a tracking fault.
 *
 * The decision it supports: check the tag, the import or the upload job today,
 * before the bid strategy learns from the gap. It never changes a conversion
 * action, a goal or a bid strategy.
 *
 * Preview covers every AdsApp call below, but email still sends and the Sheet
 * still writes during a preview if CONFIG.emailAddress or CONFIG.sheetUrl are
 * set, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when every action looks normal.
 */

var CONFIG = {
  checkDays: 2,                  // Recent complete days judged per action. Every one must be low to flag a drop.
  webEndOffsetDays: 1,           // Web, call and app actions: the newest judged day is this many days ago (1 = yesterday).
  importedEndOffsetDays: 3,      // Uploaded, GA4-imported, CRM and store actions arrive late; judge days further back.
  baselineWeeks: 4,              // Same-weekday baseline: median of this many prior weeks.
  minBaselineDaily: 3,           // A judged day needs a baseline median of at least this many conversions, or the action is low_volume.
  dropRatio: 0.5,                // Dropped: every judged day under this share of its baseline median.
  spikeRatio: 3,                 // Spiked: judged days together at least this multiple of their baselines.
  trafficDropRatio: 0.5,         // Clicks on the judged days under this share of their baseline: a drop is labelled traffic_drop.
  primaryOnly: false,            // true = judge only actions that count in the Conversions column.
  maxRowsToLog: 100,
  emailAddress: '',              // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                  // Leave blank to skip Sheets output. Writes live even during Preview.
};

var FIRST_CHECKS = 'Before acting: for a silent or dropped web action, open Goals > Conversions > Summary and the tag diagnostics, ' +
  'then check for a site release, a tag manager publish or a consent banner change on or just before the first low day. ' +
  'For an imported action, check the upload job, the GA4 link or the CRM connector. A spiked action often means a tag firing twice ' +
  'or a second action counting the same event. Counts use conversion date, so a late-arriving conversion can still raise a day. ' +
  'This report changes nothing.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var range = dataRange(todayYmd, CONFIG);

  var actions = runSearch(conversionActionQuery()).map(mapActionRow);
  var daily = runSearch(dailyConversionsQuery(range)).map(mapDailyRow);
  var clicks = runSearch(dailyClicksQuery(range)).map(mapClicksRow);

  var report = buildReport(actions, daily, clicks, todayYmd, CONFIG);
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

function conversionActionQuery() {
  return [
    'SELECT conversion_action.resource_name, conversion_action.id, conversion_action.name,',
    'conversion_action.status, conversion_action.type, conversion_action.category,',
    'conversion_action.primary_for_goal, conversion_action.include_in_conversions_metric',
    'FROM conversion_action',
    "WHERE conversion_action.status = 'ENABLED'",
  ].join(' ');
}

function dailyConversionsQuery(range) {
  return [
    'SELECT segments.conversion_action, segments.date, metrics.all_conversions_by_conversion_date',
    'FROM customer',
    "WHERE segments.date BETWEEN '" + range.start + "' AND '" + range.end + "'",
  ].join(' ');
}

function dailyClicksQuery(range) {
  return [
    'SELECT segments.date, metrics.clicks',
    'FROM customer',
    "WHERE segments.date BETWEEN '" + range.start + "' AND '" + range.end + "'",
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
  var n = report.summary.flagged;
  var subject = (n ? 'Conversion actions to check: ' + n : 'Conversion heartbeat: all judged actions normal') + ' (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = ['tier', 'action', 'type', 'category', 'primary', 'judgedDays', 'judged', 'baseline', 'ratio', 'clicksRatio', 'lastDayWithConversions'];
  var body = report.rows.map(function(r) {
    return [r.tier, r.actionName, r.type, r.category, r.primary, r.judgedDays.join(' '), r.judgedTotal, r.baselineTotal,
      r.ratio, r.clicksRatio, r.lastDayWithConversions];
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

var IMPORTED_TYPE_PATTERN = /UPLOAD|GOOGLE_ANALYTICS|SALESFORCE|STORE_SALES|STORE_VISITS|THIRD_PARTY|SEARCH_ADS_360|FLOODLIGHT/;

function addDaysYmd(ymd, days) {
  var parts = ymd.split('-').map(Number);
  var d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  d.setUTCDate(d.getUTCDate() + days);
  var mm = String(d.getUTCMonth() + 1);
  var dd = String(d.getUTCDate());
  return d.getUTCFullYear() + '-' + (mm.length < 2 ? '0' + mm : mm) + '-' + (dd.length < 2 ? '0' + dd : dd);
}

function isImported(type) { return IMPORTED_TYPE_PATTERN.test(type || ''); }

/** Days judged for one action, newest first. */
function judgedDaysFor(type, todayYmd, config) {
  var offset = isImported(type) ? config.importedEndOffsetDays : config.webEndOffsetDays;
  var days = [];
  for (var i = 0; i < config.checkDays; i++) days.push(addDaysYmd(todayYmd, -(offset + i)));
  return days;
}

/** One query range covers the oldest baseline day of the slowest action through the newest judged day. */
function dataRange(todayYmd, config) {
  var maxOffset = Math.max(config.webEndOffsetDays, config.importedEndOffsetDays) + config.checkDays - 1;
  var minOffset = Math.min(config.webEndOffsetDays, config.importedEndOffsetDays);
  return { start: addDaysYmd(todayYmd, -(maxOffset + 7 * config.baselineWeeks)), end: addDaysYmd(todayYmd, -minOffset) };
}

function baselineDays(day, config) {
  var out = [];
  for (var w = 1; w <= config.baselineWeeks; w++) out.push(addDaysYmd(day, -7 * w));
  return out;
}

function median(values) {
  var v = values.slice().sort(function(a, b) { return a - b; });
  if (!v.length) return 0;
  var mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

function mapActionRow(row) {
  var a = row.conversionAction || {};
  return {
    resourceName: a.resourceName || '', actionId: String(a.id), actionName: a.name || '', status: a.status || '',
    type: a.type || '', category: a.category || '', primaryForGoal: a.primaryForGoal === true,
    includeInConversions: a.includeInConversionsMetric === true,
  };
}

function mapDailyRow(row) {
  var s = row.segments || {};
  var m = row.metrics || {};
  return { action: s.conversionAction || '', date: s.date || '', value: Number(m.allConversionsByConversionDate || 0) };
}

function mapClicksRow(row) {
  var s = row.segments || {};
  var m = row.metrics || {};
  return { date: s.date || '', clicks: Number(m.clicks || 0) };
}

function round1(value) { return Math.round(value * 10) / 10; }
function round2(value) { return Math.round(value * 100) / 100; }

var TIER_ORDER = ['silent', 'dropped', 'spiked', 'traffic_drop', 'low_volume', 'normal'];

function buildReport(actions, dailyRows, clickRows, todayYmd, config) {
  var byAction = {};
  dailyRows.forEach(function(r) {
    var m = byAction[r.action] || (byAction[r.action] = {});
    m[r.date] = (m[r.date] || 0) + r.value;
  });
  var clicksByDay = {};
  clickRows.forEach(function(r) { clicksByDay[r.date] = (clicksByDay[r.date] || 0) + r.clicks; });
  var range = dataRange(todayYmd, config);

  var enabled = actions.filter(function(a) { return a.status === 'ENABLED'; });
  var counts = { actionsRead: enabled.length, skippedSecondary: 0, noHistory: 0 };
  var rows = [];
  enabled
    .sort(function(a, b) { return a.actionId.localeCompare(b.actionId); })
    .forEach(function(a) {
      var primary = a.primaryForGoal || a.includeInConversions;
      if (config.primaryOnly && !primary) { counts.skippedSecondary++; return; }
      var series = byAction[a.resourceName] || {};
      var anyHistory = Object.keys(series).some(function(d) { return series[d] > 0; });
      if (!anyHistory) { counts.noHistory++; return; }

      var days = judgedDaysFor(a.type, todayYmd, config);
      var judged = [], bases = [], clicksJudged = 0, clicksBase = 0;
      days.forEach(function(d) {
        judged.push(series[d] || 0);
        bases.push(median(baselineDays(d, config).map(function(b) { return series[b] || 0; })));
        clicksJudged += clicksByDay[d] || 0;
        clicksBase += median(baselineDays(d, config).map(function(b) { return clicksByDay[b] || 0; }));
      });
      var judgedTotal = judged.reduce(function(s, v) { return s + v; }, 0);
      var baselineTotal = bases.reduce(function(s, v) { return s + v; }, 0);
      var clicksRatio = clicksBase > 0 ? clicksJudged / clicksBase : null;
      var lastDay = Object.keys(series).filter(function(d) { return series[d] > 0 && d <= range.end; }).sort().pop() || '';

      var row = {
        tier: '', actionId: a.actionId, actionName: a.actionName, type: a.type, category: a.category, primary: primary,
        imported: isImported(a.type), judgedDays: days, judged: judged.map(round2), baseline: bases.map(round2),
        judgedTotal: round2(judgedTotal), baselineTotal: round2(baselineTotal),
        ratio: baselineTotal > 0 ? round2(judgedTotal / baselineTotal) : '',
        clicksRatio: clicksRatio === null ? '' : round2(clicksRatio), lastDayWithConversions: lastDay,
      };

      var enoughBaseline = bases.every(function(b) { return b >= config.minBaselineDaily; });
      if (!enoughBaseline) row.tier = 'low_volume';
      else if (judgedTotal === 0) row.tier = 'silent';
      else if (judged.every(function(v, i) { return v < config.dropRatio * bases[i]; })) {
        row.tier = clicksRatio !== null && clicksRatio < config.trafficDropRatio ? 'traffic_drop' : 'dropped';
      } else if (judgedTotal >= config.spikeRatio * baselineTotal) row.tier = 'spiked';
      else row.tier = 'normal';
      rows.push(row);
    });

  rows.sort(function(a, b) {
    var ta = TIER_ORDER.indexOf(a.tier), tb = TIER_ORDER.indexOf(b.tier);
    if (ta !== tb) return ta - tb;
    if (a.primary !== b.primary) return a.primary ? -1 : 1;
    return (b.baselineTotal - a.baselineTotal) || a.actionId.localeCompare(b.actionId);
  });

  var byTier = {};
  TIER_ORDER.forEach(function(k) { byTier[k] = 0; });
  rows.forEach(function(r) { byTier[r.tier]++; });
  var flagged = byTier.silent + byTier.dropped + byTier.spiked;
  var flaggedPrimary = rows.filter(function(r) { return r.primary && ['silent', 'dropped', 'spiked'].indexOf(r.tier) !== -1; }).length;
  var summary = {
    actionsRead: counts.actionsRead, judged: rows.length - byTier.low_volume, lowVolume: byTier.low_volume,
    noHistory: counts.noHistory, skippedSecondary: counts.skippedSecondary, flagged: flagged, flaggedPrimary: flaggedPrimary,
    byTier: byTier,
  };
  var heartbeat = 'Ran ' + todayYmd + ' over ' + range.start + '..' + range.end + '. ' + summary.actionsRead +
    ' enabled conversion actions read, ' + summary.judged + ' judged against a ' + config.baselineWeeks +
    '-week same-weekday baseline, ' + summary.lowVolume + ' too low-volume to judge, ' + summary.noHistory +
    ' with no conversions in the range. Flagged: ' + byTier.silent + ' silent, ' + byTier.dropped + ' dropped, ' +
    byTier.spiked + ' spiked (' + flaggedPrimary + ' primary); ' + byTier.traffic_drop +
    ' fell with traffic. Read-only: nothing was changed.';
  return { range: range, summary: summary, heartbeat: heartbeat, rows: rows };
}

var TIER_TEXT = {
  silent: 'Silent: zero conversions on every judged day against a normal baseline',
  dropped: 'Dropped: every judged day under half its same-weekday baseline, with traffic holding',
  spiked: 'Spiked: judged days at three times their baseline or more (check for double firing)',
  traffic_drop: 'Fell with traffic: clicks dropped as hard, so this is likely volume, not tracking',
  low_volume: 'Too few conversions on a normal day to judge',
  normal: 'Normal',
};

function formatReportLines(report, maxRows) {
  var lines = ['Conversion-action silent-drop heartbeat (read-only)', report.heartbeat, ''];
  if (!report.rows.length) {
    lines.push('No enabled conversion action recorded a conversion in the range. If the account should be converting, check tracking first.');
    return lines;
  }
  if (!report.summary.flagged) lines.push('No judged conversion action went silent, dropped or spiked this run.');
  var shown = 0;
  var lastTier = '';
  report.rows.forEach(function(r) {
    if (shown >= maxRows || r.tier === 'normal') return;
    if (r.tier !== lastTier) { lines.push('', '== ' + r.tier + ': ' + TIER_TEXT[r.tier]); lastTier = r.tier; }
    shown++;
    var dayText = r.judgedDays.map(function(d, i) { return d + ' ' + r.judged[i] + ' vs ' + r.baseline[i]; }).join(', ');
    lines.push('[' + r.tier + '] ' + r.actionName + ' | ' + r.type + (r.imported ? ' (imported)' : '') + ' | ' + r.category +
      ' | ' + (r.primary ? 'primary' : 'secondary') + ' | ' + dayText +
      (r.clicksRatio === '' ? '' : ' | clicks ' + Math.round(100 * r.clicksRatio) + '% of baseline') +
      ' | last day with conversions ' + (r.lastDayWithConversions || 'none'));
  });
  var listable = report.rows.filter(function(r) { return r.tier !== 'normal'; }).length;
  if (listable > shown) lines.push('Omitted ' + (listable - shown) + ' rows.');
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, isImported: isImported, judgedDaysFor: judgedDaysFor, dataRange: dataRange, median: median,
    mapActionRow: mapActionRow, mapDailyRow: mapDailyRow, mapClicksRow: mapClicksRow,
    conversionActionQuery: conversionActionQuery, dailyConversionsQuery: dailyConversionsQuery, dailyClicksQuery: dailyClicksQuery,
    buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
