/**
 * Google Ads conversion value drift heartbeat
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Value-based bidding (Target ROAS, Maximize conversion value) treats whatever
 * value arrives with a conversion as true. A checkout release, an ecommerce app
 * update or a tag manager publish can change that value while the conversion
 * count stays normal: the value goes to zero, falls back to the action's
 * default, arrives in cents instead of units, or starts including tax. A
 * count-based heartbeat sees nothing wrong.
 *
 * This script compares each enabled conversion action's value per conversion
 * over its most recent complete days with the same action's previous four
 * weeks, counted by conversion date, and tiers the actions whose value moved:
 *
 *   value_missing     conversions arrive, value is zero, and it was not before
 *   default_fallback  value per conversion now sits on the action's default
 *                     value, which it did not before (dynamic value not passed)
 *   scale_jump        value per conversion moved 10x or more either way
 *                     (units versus cents, currency, a value multiplied twice)
 *   shifted_up        up by 30% or more (tax, shipping, a new value rule)
 *   shifted_down      down by 25% or more (discounts, net versus gross)
 *   low_volume        too few conversions on either side to judge
 *   normal
 *
 * Actions that never carried a value in the range are counted, not listed.
 * Imported actions (offline uploads, GA4 imports, CRM and store sales) arrive
 * late, so their recent window ends further back (importedEndOffsetDays).
 *
 * The decision it supports: check what the tag, app or upload is sending
 * today, before value-based bidding learns from it. It never changes a
 * conversion action, a value rule, a goal or a bid strategy.
 *
 * Preview covers every AdsApp call below, but email still sends and the Sheet
 * still writes during a preview if CONFIG.emailAddress or CONFIG.sheetUrl are
 * set, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when every action looks normal.
 */

var CONFIG = {
  recentDays: 7,                 // Complete days in the recent window.
  webEndOffsetDays: 1,           // Web, call and app actions: the recent window ends this many days ago (1 = yesterday).
  importedEndOffsetDays: 3,      // Uploaded, GA4-imported, CRM and store actions arrive late; end their window further back.
  baselineDays: 28,              // Days immediately before the recent window used as the baseline.
  minRecentConversions: 10,      // The recent window needs at least this many conversions to judge value per conversion.
  minBaselineConversions: 20,    // The baseline needs at least this many.
  shiftUpRatio: 1.3,             // shifted_up: recent value per conversion at least this multiple of baseline. Lower it if order values are stable.
  shiftDownRatio: 0.75,          // shifted_down: at most this share of baseline.
  scaleJumpRatio: 10,            // scale_jump: this multiple either way (10 = 10x up or a tenth or less).
  defaultTolerance: 0.01,        // default_fallback: within 1% of the action's default value.
  defaultShareFloor: 0.8,        // ...and the baseline sat at least 20% away from it.
  primaryOnly: false,            // true = judge only actions that count in the Conversions column.
  maxRowsToLog: 100,
  emailAddress: '',              // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                  // Leave blank to skip Sheets output. Writes live even during Preview.
};

var FIRST_CHECKS = 'Before acting: place a test order or submit a test lead and read the value the tag actually sends ' +
  '(Tag Assistant or the data layer), then look for a checkout, ecommerce app, tag manager or currency change on or just before ' +
  'the recent window. For an imported action, check the upload file or the GA4 purchase revenue. A value rule added in ' +
  'Goals > Value rules also moves this number. Values use conversion date and include value-rule adjustments; a late ' +
  'conversion or a restatement can still move a day. This report changes nothing.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var range = dataRange(todayYmd, CONFIG);

  var actions = runSearch(conversionActionQuery()).map(mapActionRow);
  var daily = runSearch(dailyValueQuery(range)).map(mapDailyRow);

  var report = buildReport(actions, daily, todayYmd, CONFIG);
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
    'conversion_action.primary_for_goal, conversion_action.include_in_conversions_metric,',
    'conversion_action.value_settings.default_value, conversion_action.value_settings.always_use_default_value',
    'FROM conversion_action',
    "WHERE conversion_action.status = 'ENABLED'",
  ].join(' ');
}

function dailyValueQuery(range) {
  return [
    'SELECT segments.conversion_action, segments.date,',
    'metrics.all_conversions_by_conversion_date, metrics.all_conversions_value_by_conversion_date',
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
  var subject = (n ? 'Conversion values to check: ' + n : 'Conversion value heartbeat: all judged actions normal') + ' (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = ['tier', 'action', 'type', 'category', 'primary', 'recentWindow', 'recentConversions', 'recentValue',
    'recentValuePerConv', 'baselineConversions', 'baselineValuePerConv', 'ratio', 'defaultValue', 'firstShiftedDay'];
  var body = report.rows.map(function(r) {
    return [r.tier, r.actionName, r.type, r.category, r.primary, r.recentStart + '..' + r.recentEnd, r.recentConversions,
      r.recentValue, r.recentValuePerConv, r.baselineConversions, r.baselineValuePerConv, r.ratio, r.defaultValue, r.firstShiftedDay];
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

/** Recent and baseline windows for one action. */
function windowsFor(type, todayYmd, config) {
  var offset = isImported(type) ? config.importedEndOffsetDays : config.webEndOffsetDays;
  var recentEnd = addDaysYmd(todayYmd, -offset);
  var recentStart = addDaysYmd(recentEnd, -(config.recentDays - 1));
  var baselineEnd = addDaysYmd(recentStart, -1);
  var baselineStart = addDaysYmd(baselineEnd, -(config.baselineDays - 1));
  return { recentStart: recentStart, recentEnd: recentEnd, baselineStart: baselineStart, baselineEnd: baselineEnd };
}

/** One query range covers the oldest baseline day of the slowest action through the newest recent day. */
function dataRange(todayYmd, config) {
  var maxOffset = Math.max(config.webEndOffsetDays, config.importedEndOffsetDays);
  var minOffset = Math.min(config.webEndOffsetDays, config.importedEndOffsetDays);
  return {
    start: addDaysYmd(todayYmd, -(maxOffset + config.recentDays + config.baselineDays - 1)),
    end: addDaysYmd(todayYmd, -minOffset),
  };
}

function mapActionRow(row) {
  var a = row.conversionAction || {};
  var v = a.valueSettings || {};
  return {
    resourceName: a.resourceName || '', actionId: String(a.id), actionName: a.name || '', status: a.status || '',
    type: a.type || '', category: a.category || '', primaryForGoal: a.primaryForGoal === true,
    includeInConversions: a.includeInConversionsMetric === true,
    defaultValue: v.defaultValue === undefined || v.defaultValue === null ? null : Number(v.defaultValue),
    alwaysUseDefault: v.alwaysUseDefaultValue === true,
  };
}

function mapDailyRow(row) {
  var s = row.segments || {};
  var m = row.metrics || {};
  return {
    action: s.conversionAction || '', date: s.date || '',
    conversions: Number(m.allConversionsByConversionDate || 0),
    value: Number(m.allConversionsValueByConversionDate || 0),
  };
}

function round2(value) { return Math.round(value * 100) / 100; }

function sumWindow(series, start, end) {
  var out = { conversions: 0, value: 0 };
  Object.keys(series).forEach(function(d) {
    if (d >= start && d <= end) { out.conversions += series[d].conversions; out.value += series[d].value; }
  });
  return out;
}

function near(a, b, tolerance) { return b > 0 && Math.abs(a - b) <= tolerance * b; }

/** First day in the recent window whose own value per conversion sits outside the normal band. */
function firstShiftedDay(series, w, baseVpc, config) {
  for (var d = w.recentStart; d <= w.recentEnd; d = addDaysYmd(d, 1)) {
    var day = series[d];
    if (!day || day.conversions <= 0) continue;
    var r = baseVpc > 0 ? (day.value / day.conversions) / baseVpc : 0;
    if (r >= config.shiftUpRatio || r <= config.shiftDownRatio) return d;
  }
  return '';
}

var TIER_ORDER = ['value_missing', 'default_fallback', 'scale_jump', 'shifted_up', 'shifted_down', 'low_volume', 'normal'];
var FLAG_TIERS = ['value_missing', 'default_fallback', 'scale_jump', 'shifted_up', 'shifted_down'];

function classify(recent, base, recentVpc, baseVpc, action, config) {
  if (recent.conversions < config.minRecentConversions || base.conversions < config.minBaselineConversions) return 'low_volume';
  if (recent.value === 0) return 'value_missing';
  var d = action.defaultValue;
  if (!action.alwaysUseDefault && d !== null && d > 0 && near(recentVpc, d, config.defaultTolerance) &&
      !near(baseVpc, d, 1 - config.defaultShareFloor)) return 'default_fallback';
  var ratio = recentVpc / baseVpc;
  if (ratio >= config.scaleJumpRatio || ratio <= 1 / config.scaleJumpRatio) return 'scale_jump';
  if (ratio >= config.shiftUpRatio) return 'shifted_up';
  if (ratio <= config.shiftDownRatio) return 'shifted_down';
  return 'normal';
}

function buildReport(actions, dailyRows, todayYmd, config) {
  var byAction = {};
  dailyRows.forEach(function(r) {
    var m = byAction[r.action] || (byAction[r.action] = {});
    var day = m[r.date] || (m[r.date] = { conversions: 0, value: 0 });
    day.conversions += r.conversions;
    day.value += r.value;
  });
  var range = dataRange(todayYmd, config);

  var enabled = actions.filter(function(a) { return a.status === 'ENABLED'; });
  var counts = { actionsRead: enabled.length, skippedSecondary: 0, noValue: 0, fixedValue: 0 };
  var rows = [];
  enabled
    .sort(function(a, b) { return a.actionId.localeCompare(b.actionId); })
    .forEach(function(a) {
      var primary = a.primaryForGoal || a.includeInConversions;
      if (config.primaryOnly && !primary) { counts.skippedSecondary++; return; }
      var series = byAction[a.resourceName] || {};
      var w = windowsFor(a.type, todayYmd, config);
      var recent = sumWindow(series, w.recentStart, w.recentEnd);
      var base = sumWindow(series, w.baselineStart, w.baselineEnd);
      if (base.value <= 0) { counts.noValue++; return; }   // never carried a value before: nothing to drift from
      if (a.alwaysUseDefault) { counts.fixedValue++; return; } // value is fixed by setting, not by the tag

      var recentVpc = recent.conversions > 0 ? recent.value / recent.conversions : 0;
      var baseVpc = base.conversions > 0 ? base.value / base.conversions : 0;
      var tier = classify(recent, base, recentVpc, baseVpc, a, config);
      rows.push({
        tier: tier, actionId: a.actionId, actionName: a.actionName, type: a.type, category: a.category, primary: primary,
        imported: isImported(a.type), recentStart: w.recentStart, recentEnd: w.recentEnd,
        recentConversions: round2(recent.conversions), recentValue: round2(recent.value), recentValuePerConv: round2(recentVpc),
        baselineConversions: round2(base.conversions), baselineValue: round2(base.value), baselineValuePerConv: round2(baseVpc),
        ratio: baseVpc > 0 && tier !== 'low_volume' ? round2(recentVpc / baseVpc) : '',
        defaultValue: a.defaultValue === null ? '' : a.defaultValue,
        firstShiftedDay: FLAG_TIERS.indexOf(tier) !== -1 ? firstShiftedDay(series, w, baseVpc, config) : '',
      });
    });

  rows.sort(function(a, b) {
    var ta = TIER_ORDER.indexOf(a.tier), tb = TIER_ORDER.indexOf(b.tier);
    if (ta !== tb) return ta - tb;
    if (a.primary !== b.primary) return a.primary ? -1 : 1;
    return (b.baselineValue - a.baselineValue) || a.actionId.localeCompare(b.actionId);
  });

  var byTier = {};
  TIER_ORDER.forEach(function(k) { byTier[k] = 0; });
  rows.forEach(function(r) { byTier[r.tier]++; });
  var flagged = FLAG_TIERS.reduce(function(s, k) { return s + byTier[k]; }, 0);
  var flaggedPrimary = rows.filter(function(r) { return r.primary && FLAG_TIERS.indexOf(r.tier) !== -1; }).length;
  var summary = {
    actionsRead: counts.actionsRead, judged: rows.length - byTier.low_volume, lowVolume: byTier.low_volume,
    noValue: counts.noValue, fixedValue: counts.fixedValue, skippedSecondary: counts.skippedSecondary,
    flagged: flagged, flaggedPrimary: flaggedPrimary, byTier: byTier,
  };
  var heartbeat = 'Ran ' + todayYmd + ' over ' + range.start + '..' + range.end + '. ' + summary.actionsRead +
    ' enabled conversion actions read, ' + summary.judged + ' judged (last ' + config.recentDays + ' complete days against the ' +
    config.baselineDays + ' before), ' + summary.lowVolume + ' too low-volume to judge, ' + summary.noValue +
    ' carried no value, ' + summary.fixedValue + ' always use their default value. Flagged: ' + byTier.value_missing +
    ' value_missing, ' + byTier.default_fallback + ' default_fallback, ' + byTier.scale_jump + ' scale_jump, ' +
    byTier.shifted_up + ' shifted_up, ' + byTier.shifted_down + ' shifted_down (' + flaggedPrimary +
    ' primary). Read-only: nothing was changed.';
  return { range: range, summary: summary, heartbeat: heartbeat, rows: rows };
}

var TIER_TEXT = {
  value_missing: 'Value missing: conversions recorded with zero value, after a normal baseline',
  default_fallback: 'Default fallback: value per conversion now equals the action\'s default value (dynamic value likely not passed)',
  scale_jump: 'Scale jump: value per conversion moved 10x or more (units versus cents, currency, double multiplication)',
  shifted_up: 'Shifted up: value per conversion up by 30% or more (tax, shipping, a new value rule)',
  shifted_down: 'Shifted down: value per conversion down by 25% or more (discounts, net versus gross, a dropped item)',
  low_volume: 'Too few conversions to judge value per conversion',
  normal: 'Normal',
};

function formatReportLines(report, maxRows) {
  var lines = ['Conversion value drift heartbeat (read-only)', report.heartbeat, ''];
  if (!report.rows.length) {
    lines.push('No enabled conversion action carried a value in the baseline. If the account bids on value, check tracking first.');
    return lines;
  }
  if (!report.summary.flagged) lines.push('No judged conversion action changed its value per conversion this run.');
  var shown = 0;
  var lastTier = '';
  report.rows.forEach(function(r) {
    if (shown >= maxRows || r.tier === 'normal') return;
    if (r.tier !== lastTier) { lines.push('', '== ' + r.tier + ': ' + TIER_TEXT[r.tier]); lastTier = r.tier; }
    shown++;
    lines.push('[' + r.tier + '] ' + r.actionName + ' | ' + r.type + (r.imported ? ' (imported)' : '') + ' | ' + r.category +
      ' | ' + (r.primary ? 'primary' : 'secondary') + ' | ' + r.recentStart + '..' + r.recentEnd + ': ' + r.recentConversions +
      ' conv, ' + r.recentValuePerConv + ' per conv vs ' + r.baselineValuePerConv + ' before (' + r.baselineConversions + ' conv)' +
      (r.ratio === '' ? '' : ' | ratio ' + r.ratio) +
      (r.defaultValue === '' ? '' : ' | default value ' + r.defaultValue) +
      (r.firstShiftedDay ? ' | first shifted day ' + r.firstShiftedDay : ''));
  });
  var listable = report.rows.filter(function(r) { return r.tier !== 'normal'; }).length;
  if (listable > shown) lines.push('Omitted ' + (listable - shown) + ' rows.');
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, isImported: isImported, windowsFor: windowsFor, dataRange: dataRange, classify: classify,
    mapActionRow: mapActionRow, mapDailyRow: mapDailyRow, firstShiftedDay: firstShiftedDay,
    conversionActionQuery: conversionActionQuery, dailyValueQuery: dailyValueQuery,
    buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
