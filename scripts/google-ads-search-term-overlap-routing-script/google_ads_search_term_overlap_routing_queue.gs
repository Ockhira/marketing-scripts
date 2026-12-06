/**
 * Google Ads search-term overlap routing queue
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * One search term can be served by keywords in several ad groups. Google says
 * keywords in the same account do not bid against each other in the auction,
 * but which ad group serves decides the ad, the landing page and the bid, so a
 * split query can keep landing in the ad group that converts it worst.
 *
 * This script reads the search terms report by ad group, finds every term
 * served by two or more enabled Search ad groups, picks the ad group that
 * converts it at the lowest cost (the "owner"), and lists the other ad groups
 * that keep spending on it at a clearly worse cost per conversion (or with no
 * conversions at all). The suggested action is an exact-match negative for that
 * term in the leaking ad group. The script never adds the negative itself.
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
  endOffsetDays: 3,              // Window ends this many days ago, so recent conversions have time to arrive.
  minTermClicks: 10,             // A split term needs this many clicks across its ad groups before it is judged.
  minOwnerConversions: 2,        // The owner ad group needs at least this many conversions on the term.
  minLeakCost: 20,               // A leaking ad group must have spent at least this much (account currency) on the term.
  cpaGapPct: 50,                 // Leak when its CPA on the term is at least this % above the owner's CPA.
  maxRowsToLog: 100,
  emailAddress: '',              // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                  // Leave blank to skip Sheets output. Writes live even during Preview.
};

var FIRST_CHECKS = 'Before acting: open each leaking ad group and confirm the owner\'s ad and landing page really fit the query better, and ' +
  'that both ad groups count the same conversion actions. An exact-match negative in the leaking ad group stops only that exact query there; ' +
  'close variants still match. Where the leak has the term as its own keyword (leak_has_keyword), a negative would block that keyword, so ' +
  'decide which ad group should own it first. This report changes nothing.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var termRows = runSearch(searchTermQuery(window)).map(mapTermRow);
  var totals = runSearch(searchTotalsQuery(window)).map(mapTotalsRow);

  var report = buildReport(termRows, totals, window, CONFIG);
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

function searchTermQuery(window) {
  return [
    'SELECT campaign.id, campaign.name, ad_group.id, ad_group.name,',
    'search_term_view.search_term, search_term_view.status,',
    'metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions',
    'FROM search_term_view',
    "WHERE campaign.advertising_channel_type = 'SEARCH'",
    "AND campaign.status = 'ENABLED'",
    "AND ad_group.status = 'ENABLED'",
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
}

function searchTotalsQuery(window) {
  return [
    'SELECT campaign.id, metrics.cost_micros',
    'FROM campaign',
    "WHERE campaign.advertising_channel_type = 'SEARCH'",
    "AND campaign.status = 'ENABLED'",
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
  var subject = 'Search-term overlap: ' + report.summary.leakRows + ' ad groups to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'tier', 'searchTerm', 'leakCampaign', 'leakAdGroup', 'leakStatus', 'leakClicks', 'leakCost', 'leakConversions', 'leakCpa',
    'ownerCampaign', 'ownerAdGroup', 'ownerConversions', 'ownerCpa', 'cpaGapPct', 'adGroupsServing', 'suggestedAction',
  ];
  var body = report.rows.map(function(r) {
    return [
      r.tier, r.term, r.leakCampaign, r.leakAdGroup, r.leakStatus, r.leakClicks, r.leakCost, r.leakConversions, r.leakCpa,
      r.ownerCampaign, r.ownerAdGroup, r.ownerConversions, r.ownerCpa, r.cpaGapPct, r.adGroupsServing, r.suggestedAction,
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

function computeWindow(todayYmd, config) {
  var end = addDaysYmd(todayYmd, -config.endOffsetDays);
  return { start: addDaysYmd(end, -(config.windowDays - 1)), end: end };
}

function mapTermRow(row) {
  var c = row.campaign || {};
  var g = row.adGroup || {};
  var v = row.searchTermView || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '', adGroupId: String(g.id), adGroupName: g.name || '',
    term: String(v.searchTerm || ''), status: String(v.status || 'NONE'),
    impressions: Number(m.impressions || 0), clicks: Number(m.clicks || 0),
    costMicros: Number(m.costMicros || 0), conversions: Number(m.conversions || 0),
  };
}

function mapTotalsRow(row) {
  var c = row.campaign || {};
  var m = row.metrics || {};
  return { campaignId: String(c.id), costMicros: Number(m.costMicros || 0) };
}

function round1(value) { return Math.round(value * 10) / 10; }
function round2(value) { return Math.round(value * 100) / 100; }

/** Case and spacing only. Close variants stay separate terms, as in the report. */
function normalizeTerm(text) {
  return String(text).toLowerCase().replace(/\s+/g, ' ').trim();
}

function isExcludedStatus(status) {
  return status === 'EXCLUDED' || status === 'ADDED_EXCLUDED';
}

/**
 * Sum rows per (term, ad group). The report returns one row per term, ad
 * group and matched keyword or date split, so the same pair can repeat.
 */
function groupTerms(termRows) {
  var byTerm = {};
  termRows.forEach(function(r) {
    var key = normalizeTerm(r.term);
    if (!key) return;
    var t = byTerm[key] || (byTerm[key] = { term: key, groups: {} });
    var g = t.groups[r.adGroupId] || (t.groups[r.adGroupId] = {
      adGroupId: r.adGroupId, adGroupName: r.adGroupName, campaignId: r.campaignId, campaignName: r.campaignName,
      statuses: {}, impressions: 0, clicks: 0, costMicros: 0, conversions: 0,
    });
    g.statuses[r.status] = true;
    g.impressions += r.impressions;
    g.clicks += r.clicks;
    g.costMicros += r.costMicros;
    g.conversions += r.conversions;
  });
  return Object.keys(byTerm).map(function(k) {
    var t = byTerm[k];
    t.groupList = Object.keys(t.groups).map(function(id) {
      var g = t.groups[id];
      g.cost = round2(g.costMicros / 1e6);
      g.cpa = g.conversions > 0 ? round2(g.cost / g.conversions) : null;
      var s = Object.keys(g.statuses);
      g.status = s.filter(isExcludedStatus)[0] || (s.indexOf('ADDED') !== -1 ? 'ADDED' : s.sort()[0]);
      return g;
    });
    return t;
  });
}

/** Lowest CPA among ad groups with enough conversions; ties go to more conversions, then ad group ID. */
function pickOwner(groups, config) {
  var eligible = groups.filter(function(g) {
    return g.conversions >= config.minOwnerConversions && !isExcludedStatus(g.status);
  });
  if (!eligible.length) return null;
  eligible.sort(function(a, b) {
    return (a.cpa - b.cpa) || (b.conversions - a.conversions) || (a.adGroupId < b.adGroupId ? -1 : 1);
  });
  return eligible[0];
}

function buildReport(termRows, totals, window, config) {
  var terms = groupTerms(termRows);
  var visibleCostMicros = termRows.reduce(function(s, r) { return s + r.costMicros; }, 0);
  var totalCostMicros = totals.reduce(function(s, r) { return s + r.costMicros; }, 0);
  var coveragePct = totalCostMicros > 0 ? round1(100 * visibleCostMicros / totalCostMicros) : null;

  var summary = {
    termsRead: terms.length, splitTerms: 0, judgedTerms: 0, thinTerms: 0, noConversionTerms: 0,
    leakRows: 0, leakCost: 0, alreadyExcluded: 0, leakHasKeyword: 0, reportCoveragePct: coveragePct,
  };
  var rows = [];
  var noConversion = [];

  terms.forEach(function(t) {
    var serving = t.groupList.filter(function(g) { return g.impressions > 0 || g.clicks > 0; });
    if (serving.length < 2) return;
    summary.splitTerms++;
    var clicks = serving.reduce(function(s, g) { return s + g.clicks; }, 0);
    if (clicks < config.minTermClicks) { summary.thinTerms++; return; }
    var conversions = serving.reduce(function(s, g) { return s + g.conversions; }, 0);
    if (conversions === 0) {
      summary.noConversionTerms++;
      noConversion.push({
        term: t.term, adGroupsServing: serving.length, clicks: clicks,
        cost: round2(serving.reduce(function(s, g) { return s + g.cost; }, 0)),
      });
      return;
    }
    var owner = pickOwner(serving, config);
    if (!owner) { summary.thinTerms++; return; }
    summary.judgedTerms++;

    serving.forEach(function(g) {
      if (g === owner || g.cost < config.minLeakCost) return;
      var gap = g.cpa === null ? null : round1(100 * (g.cpa - owner.cpa) / owner.cpa);
      var worse = g.cpa === null ? g.cost >= owner.cpa : gap >= config.cpaGapPct;
      if (!worse) return;
      var tier;
      var action;
      if (isExcludedStatus(g.status)) {
        summary.alreadyExcluded++;
        return;
      } else if (g.status === 'ADDED') {
        tier = 'leak_has_keyword';
        action = 'Term is a keyword in this ad group; decide which ad group owns it before adding any negative';
        summary.leakHasKeyword++;
      } else {
        tier = g.conversions === 0 ? 'leak_no_conversions' : 'leak_worse_cpa';
        action = 'Review: add [' + t.term + '] as an exact-match negative in this ad group';
      }
      summary.leakRows++;
      summary.leakCost = round2(summary.leakCost + g.cost);
      rows.push({
        tier: tier, term: t.term,
        leakCampaign: g.campaignName, leakAdGroup: g.adGroupName, leakAdGroupId: g.adGroupId, leakStatus: g.status,
        leakClicks: g.clicks, leakCost: g.cost, leakConversions: round2(g.conversions), leakCpa: g.cpa === null ? '' : g.cpa,
        ownerCampaign: owner.campaignName, ownerAdGroup: owner.adGroupName, ownerAdGroupId: owner.adGroupId,
        ownerConversions: round2(owner.conversions), ownerCpa: owner.cpa,
        cpaGapPct: gap === null ? '' : gap, sameCampaign: g.campaignId === owner.campaignId,
        adGroupsServing: serving.length, suggestedAction: action,
      });
    });
  });

  rows.sort(function(a, b) { return (b.leakCost - a.leakCost) || (a.term < b.term ? -1 : a.term > b.term ? 1 : 0); });
  noConversion.sort(function(a, b) { return (b.cost - a.cost) || (a.term < b.term ? -1 : 1); });

  var heartbeat = 'Ran ' + window.start + '..' + window.end + '. ' + summary.termsRead + ' search terms read, ' +
    summary.splitTerms + ' served by 2+ ad groups, ' + summary.judgedTerms + ' with a clear owner, ' +
    summary.leakRows + ' leaking ad group rows (cost ' + summary.leakCost + '). ' +
    (coveragePct === null ? 'No Search cost in the window. ' : 'Search terms report shows ' + coveragePct + '% of Search cost. ') +
    'Read-only: nothing was changed.';

  return { window: window, summary: summary, heartbeat: heartbeat, rows: rows, noConversion: noConversion, firstChecks: FIRST_CHECKS };
}

function formatReportLines(report, maxRows) {
  var lines = [report.heartbeat];
  var s = report.summary;
  if (s.reportCoveragePct !== null && s.reportCoveragePct < 60) {
    lines.push('Note: under 60% of Search cost is visible as named search terms, so overlap is understated.');
  }
  lines.push(s.thinTerms + ' split terms had too few clicks or conversions to judge; ' + s.alreadyExcluded +
    ' leaks already carry a negative; ' + s.noConversionTerms + ' split terms converted nowhere.');
  lines.push('');
  report.rows.slice(0, maxRows).forEach(function(r) {
    lines.push('[' + r.tier + '] "' + r.term + '" | leak: ' + r.leakCampaign + ' > ' + r.leakAdGroup + ' (' + r.leakClicks + ' clicks, cost ' +
      r.leakCost + ', ' + r.leakConversions + ' conv' + (r.leakCpa === '' ? '' : ', CPA ' + r.leakCpa) + ') | owner: ' +
      r.ownerCampaign + ' > ' + r.ownerAdGroup + ' (' + r.ownerConversions + ' conv, CPA ' + r.ownerCpa + ')' +
      (r.cpaGapPct === '' ? '' : ' | gap +' + r.cpaGapPct + '%') + (r.sameCampaign ? '' : ' | cross-campaign') + ' | ' + r.suggestedAction);
  });
  if (report.rows.length > maxRows) lines.push('... ' + (report.rows.length - maxRows) + ' more rows (see the Sheet).');
  if (report.noConversion.length) {
    lines.push('');
    lines.push('Split terms with no conversions in any ad group (a negative-keyword question, not a routing one):');
    report.noConversion.slice(0, 10).forEach(function(n) {
      lines.push('  "' + n.term + '" | ' + n.adGroupsServing + ' ad groups, ' + n.clicks + ' clicks, cost ' + n.cost);
    });
  }
  lines.push('');
  lines.push(report.firstChecks);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    CONFIG: CONFIG, computeWindow: computeWindow, mapTermRow: mapTermRow, mapTotalsRow: mapTotalsRow,
    normalizeTerm: normalizeTerm, groupTerms: groupTerms, pickOwner: pickOwner, buildReport: buildReport,
    formatReportLines: formatReportLines, searchTermQuery: searchTermQuery, searchTotalsQuery: searchTotalsQuery,
  };
}
