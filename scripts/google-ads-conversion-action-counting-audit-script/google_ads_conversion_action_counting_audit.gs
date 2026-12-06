/**
 * Google Ads conversion-action counting and duplication audit
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Reads every enabled conversion action in the account with its settings and
 * its volume over a window, then lists the settings that most often inflate
 * or hide conversions: several primary actions of one category with similar
 * volume, "Every" counting on a lead action, "One" counting on a purchase
 * action, and a primary action that recorded nothing. Each row is a question
 * for the account owner, not a verdict: whether a setting is wrong depends on
 * the business, so every row says what to check first.
 *
 * It never edits a conversion action. Preview covers every AdsApp call below,
 * but email still sends and the Sheet still writes during a preview if
 * CONFIG.emailAddress or CONFIG.sheetUrl are set, so leave both blank while
 * previewing. Heartbeat: every run logs (and, if configured, emails) a summary
 * line, even when nothing qualified.
 *
 * It does not read the interface's tracking status (Active, Inactive, Needs
 * attention). A zero-volume primary action is an inference from the window,
 * not Google's diagnosis.
 */

var CONFIG = {
  windowDays: 30,               // Length of the volume window.
  endOffsetDays: 1,             // 1 = window ends yesterday.
  minActionConversions: 5,      // Below this, an action is too quiet to compare for overlap.
  overlapTolerancePct: 20,      // Two primary actions of one category whose volumes differ by no more than this share overlap.
  minOverlapConversions: 10,    // The larger of two overlapping actions needs at least this many conversions.
  maxRowsToLog: 100,
  emailAddress: '',             // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                 // Leave blank to skip Sheets output. Writes live even during Preview.
};

var LEAD_CATEGORIES = {
  LEAD: true, SUBMIT_LEAD_FORM: true, QUALIFIED_LEAD: true, CONVERTED_LEAD: true,
  CONTACT: true, SIGNUP: true, BOOK_APPOINTMENT: true, REQUEST_QUOTE: true,
};
var PURCHASE_CATEGORIES = { PURCHASE: true };

var CHECKS = {
  possible_double_count: 'Check whether these actions fire for the same event (a tag and an import, or two tags). If they do, keep one primary and move the others to secondary.',
  every_on_lead: 'Check whether one person can submit the form repeatedly. If repeat submissions are the same outcome, "One" counting fits better. The change applies to future reporting only.',
  one_on_purchase: 'Check whether customers buy more than once after one click. "One" discards repeat purchases and their value. The change applies to future reporting only.',
  primary_no_volume: 'Check the action in the Google Ads interface (tracking status, last conversion) and compare with your CRM or order system before assuming the tag is broken.',
};

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var rows = runSearch(actionQuery(window)).map(mapRow);
  var report = buildReport(rows, window, CONFIG);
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

function actionQuery(window) {
  return [
    'SELECT conversion_action.id, conversion_action.name, conversion_action.status,',
    'conversion_action.type, conversion_action.category, conversion_action.origin,',
    'conversion_action.counting_type, conversion_action.primary_for_goal,',
    'metrics.all_conversions',
    'FROM conversion_action',
    "WHERE conversion_action.status = 'ENABLED'",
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
  var subject = 'Conversion action counting audit: ' + report.findings.length + ' to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = ['kind', 'category', 'actions', 'volume', 'detail', 'checkFirst'];
  var body = report.findings.map(function(f) {
    return [f.kind, f.category, f.actions.join(' | '), f.volume, f.detail, CHECKS[f.kind]];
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

function computeWindow(todayYmd, config) {
  var end = addDaysYmd(todayYmd, -config.endOffsetDays);
  return { start: addDaysYmd(end, -(config.windowDays - 1)), end: end };
}

function mapRow(row) {
  var a = row.conversionAction || {};
  var m = row.metrics || {};
  return {
    id: String(a.id),
    name: a.name || '',
    type: a.type === undefined ? 'UNKNOWN' : String(a.type),
    category: a.category === undefined ? 'UNKNOWN' : String(a.category),
    origin: a.origin === undefined ? 'UNKNOWN' : String(a.origin),
    countingType: a.countingType === undefined ? 'UNKNOWN' : String(a.countingType),
    primary: a.primaryForGoal === true,
    allConversions: Number(m.allConversions || 0),
  };
}

function round1(value) { return Math.round(value * 10) / 10; }
function describe(a) {
  return a.name + ' [' + a.type + ', ' + a.origin + ', ' + a.countingType + ', ' + round1(a.allConversions) + ' conv]';
}

function findOverlaps(group, config) {
  // Primary actions of one category, largest first; flag pairs within the tolerance.
  var active = group.filter(function(a) { return a.allConversions >= config.minActionConversions; })
    .sort(function(a, b) { return b.allConversions - a.allConversions || a.id.localeCompare(b.id); });
  var pairs = [];
  for (var i = 0; i < active.length; i++) {
    for (var j = i + 1; j < active.length; j++) {
      var big = active[i], small = active[j];
      if (big.allConversions < config.minOverlapConversions) continue;
      var gapPct = 100 * (big.allConversions - small.allConversions) / big.allConversions;
      if (gapPct <= config.overlapTolerancePct) pairs.push([big, small, gapPct]);
    }
  }
  return pairs;
}

function buildReport(rows, window, config) {
  var findings = [];
  var counts = { actionsRead: rows.length, primary: 0, possible_double_count: 0, every_on_lead: 0, one_on_purchase: 0, primary_no_volume: 0 };
  var anyVolume = rows.some(function(a) { return a.allConversions > 0; });
  var primaries = rows.filter(function(a) { return a.primary; });
  counts.primary = primaries.length;

  // 1. Primary actions of one category with near-identical volume.
  var byCategory = {};
  primaries.forEach(function(a) { (byCategory[a.category] = byCategory[a.category] || []).push(a); });
  Object.keys(byCategory).sort().forEach(function(cat) {
    findOverlaps(byCategory[cat], config).forEach(function(p) {
      counts.possible_double_count++;
      findings.push({
        kind: 'possible_double_count', category: cat,
        actions: [describe(p[0]), describe(p[1])],
        volume: round1(p[0].allConversions + p[1].allConversions),
        detail: 'Two primary ' + cat + ' actions differ by ' + round1(p[2]) + '% in volume over the window. Similar volume is a signature of one event counted twice, not proof of it.',
      });
    });
  });

  // 2 and 3. Counting type against category.
  primaries.forEach(function(a) {
    if (a.countingType === 'MANY_PER_CLICK' && LEAD_CATEGORIES[a.category]) {
      counts.every_on_lead++;
      findings.push({
        kind: 'every_on_lead', category: a.category, actions: [describe(a)], volume: round1(a.allConversions),
        detail: 'A primary ' + a.category + ' action counts every conversion after a click, so one person submitting repeatedly counts repeatedly.',
      });
    }
    if (a.countingType === 'ONE_PER_CLICK' && PURCHASE_CATEGORIES[a.category]) {
      counts.one_on_purchase++;
      findings.push({
        kind: 'one_on_purchase', category: a.category, actions: [describe(a)], volume: round1(a.allConversions),
        detail: 'A primary purchase action counts one conversion per click, so a second purchase after the same click is not counted.',
      });
    }
  });

  // 4. Primary action with no volume, only when the account recorded conversions elsewhere.
  if (anyVolume) {
    primaries.forEach(function(a) {
      if (a.allConversions === 0) {
        counts.primary_no_volume++;
        findings.push({
          kind: 'primary_no_volume', category: a.category, actions: [describe(a)], volume: 0,
          detail: 'A primary action recorded no conversions in the window while other actions did. It may be quiet, unused or broken.',
        });
      }
    });
  }

  var order = { possible_double_count: 0, every_on_lead: 1, one_on_purchase: 2, primary_no_volume: 3 };
  findings.sort(function(a, b) {
    return order[a.kind] - order[b.kind] || b.volume - a.volume || a.actions[0].localeCompare(b.actions[0]);
  });

  var heartbeat = 'Ran ' + window.start + '..' + window.end + '. ' + counts.actionsRead + ' enabled conversion actions read, ' +
    counts.primary + ' primary, ' + findings.length + ' to review (' + counts.possible_double_count + ' possible double count, ' +
    counts.every_on_lead + ' Every on lead, ' + counts.one_on_purchase + ' One on purchase, ' + counts.primary_no_volume +
    ' primary with no volume). Read-only: nothing was changed.';
  return { window: window, summary: counts, heartbeat: heartbeat, findings: findings };
}

function formatReportLines(report, maxRows) {
  var lines = ['Conversion action counting and duplication audit (read-only)', report.heartbeat, ''];
  if (!report.summary.actionsRead) {
    lines.push('No enabled conversion actions were returned. Check the account, or whether the query returns rows for actions with no volume.');
    return lines;
  }
  if (!report.findings.length) {
    lines.push('No counting or duplication question cleared the rules this run.');
    return lines;
  }
  var kinds = {};
  report.findings.slice(0, maxRows).forEach(function(f) {
    kinds[f.kind] = true;
    lines.push('[' + f.kind + '] ' + f.category + ' | ' + f.actions.join(' + ') + ' | ' + f.detail);
  });
  if (report.findings.length > maxRows) {
    lines.push('Omitted ' + (report.findings.length - maxRows) + ' lower-priority rows.');
  }
  lines.push('');
  Object.keys(CHECKS).forEach(function(k) { if (kinds[k]) lines.push(k + ': ' + CHECKS[k]); });
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, computeWindow: computeWindow, mapRow: mapRow, actionQuery: actionQuery,
    buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
