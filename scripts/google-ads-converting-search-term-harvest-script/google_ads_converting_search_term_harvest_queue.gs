/**
 * Google Ads converting search-term harvest queue
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Reads the search terms report for enabled Search campaigns over a recent
 * window and lists the queries that converted at an acceptable cost but are
 * neither a keyword nor a negative anywhere you can see: candidates to target
 * directly. It also reads enabled keywords so a term already targeted in a
 * different ad group is labelled rather than proposed twice.
 *
 * It never adds a keyword, edits a bid or changes any setting. Preview covers
 * every AdsApp call below, but email still sends and the Sheet still writes
 * during a preview if CONFIG.emailAddress or CONFIG.sheetUrl are set, so leave
 * both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing qualified, so a silent schedule means something broke.
 */

var CONFIG = {
  windowDays: 30,                  // Length of the search terms window.
  endOffsetDays: 1,                // 1 = window ends yesterday. Raise to your conversion lag to judge on settled data.
  minConversions: 2,               // A term needs at least this many conversions in the window (summed across ad groups).
  maxCpaMultiple: 1.2,             // Term CPA must be at or below this multiple of the reference CPA.
  referenceCpa: 0,                 // Account currency. 0 = use the account's own Search cost / conversions over the same window.
  minTermCost: 5,                  // Account currency. Terms that cost less than this in the window are ignored.
  minVisibleCostSharePct: 60,      // Below this share of Search cost visible in the search terms report, the report says so loudly.
  maxRowsToLog: 100,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var termRows = fetchSearchTermRows(window).map(mapTermRow);
  var keywordRows = fetchKeywordRows().map(mapKeywordRow);
  var campaignRows = fetchCampaignRows(window).map(mapCampaignRow);

  var report = buildReport(termRows, keywordRows, campaignRows, window, CONFIG);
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

function fetchSearchTermRows(window) {
  var query = [
    'SELECT',
    '  campaign.id, campaign.name, ad_group.id, ad_group.name,',
    '  search_term_view.search_term, search_term_view.status,',
    '  metrics.cost_micros, metrics.conversions, metrics.conversions_value',
    'FROM search_term_view',
    "WHERE campaign.advertising_channel_type = 'SEARCH'",
    "AND campaign.status = 'ENABLED'",
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
  return runSearch(query);
}

function fetchKeywordRows() {
  var query = [
    'SELECT',
    '  campaign.id, ad_group.id, ad_group_criterion.keyword.text',
    'FROM ad_group_criterion',
    "WHERE ad_group_criterion.type = 'KEYWORD'",
    'AND ad_group_criterion.negative = FALSE',
    "AND ad_group_criterion.status = 'ENABLED'",
    "AND campaign.status = 'ENABLED'",
    "AND ad_group.status = 'ENABLED'",
  ].join(' ');
  return runSearch(query);
}

function fetchCampaignRows(window) {
  var query = [
    'SELECT campaign.id, metrics.cost_micros, metrics.conversions',
    'FROM campaign',
    "WHERE campaign.advertising_channel_type = 'SEARCH'",
    "AND campaign.status = 'ENABLED'",
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
  return runSearch(query);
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
  var subject = 'Search term harvest queue: ' + report.summary.harvestCount +
    ' to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'tier', 'searchTerm', 'conversions', 'cost', 'cpa', 'cpaVsReference',
    'conversionValue', 'suggestedCampaign', 'suggestedAdGroup', 'suggestedMatch',
    'servedInAdGroups', 'existingKeywordIn',
  ];
  var body = report.terms.map(function(t) {
    return [
      t.tier, t.searchTerm, t.conversions, t.cost, t.cpa, t.cpaVsReference,
      t.conversionValue, t.suggestedCampaign, t.suggestedAdGroup, t.suggestedMatch,
      t.servedInAdGroups, t.existingKeywordIn,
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
    campaignId: String(c.id), campaignName: c.name,
    adGroupId: String(g.id), adGroupName: g.name,
    searchTerm: v.searchTerm, status: v.status || 'UNKNOWN',
    costMicros: Number(m.costMicros || 0),
    conversions: Number(m.conversions || 0),
    conversionsValue: Number(m.conversionsValue || 0),
  };
}

function mapKeywordRow(row) {
  var g = row.adGroup || {};
  var k = ((row.adGroupCriterion || {}).keyword) || {};
  return { adGroupId: String(g.id), text: k.text || '' };
}

function mapCampaignRow(row) {
  var m = row.metrics || {};
  return { costMicros: Number(m.costMicros || 0), conversions: Number(m.conversions || 0) };
}

/** Lowercase, drop match-type punctuation (brackets, quotes, +), collapse spaces. */
function normalizeTerm(text) {
  return String(text || '').toLowerCase().replace(/[\[\]"+]/g, '').replace(/\s+/g, ' ').trim();
}

function round1(value) { return Math.round(value * 10) / 10; }
function round2(value) { return Math.round(value * 100) / 100; }

/**
 * Combine ad-group rows into one record per normalised term. A term counts as
 * targeted or excluded if ANY row says so (ADDED, EXCLUDED, ADDED_EXCLUDED).
 */
function aggregateTerms(rows) {
  var byTerm = {};
  rows.forEach(function(r) {
    var key = normalizeTerm(r.searchTerm);
    if (!key) return;
    var t = byTerm[key];
    if (!t) {
      t = byTerm[key] = {
        searchTerm: key, costMicros: 0, conversions: 0, conversionsValue: 0,
        statuses: {}, adGroups: {},
      };
    }
    t.costMicros += r.costMicros;
    t.conversions += r.conversions;
    t.conversionsValue += r.conversionsValue;
    t.statuses[r.status] = true;
    var gk = r.adGroupId;
    if (!t.adGroups[gk]) {
      t.adGroups[gk] = { adGroupId: gk, adGroupName: r.adGroupName, campaignName: r.campaignName, conversions: 0, costMicros: 0 };
    }
    t.adGroups[gk].conversions += r.conversions;
    t.adGroups[gk].costMicros += r.costMicros;
  });
  return byTerm;
}

function keywordIndex(keywordRows) {
  var idx = {};
  keywordRows.forEach(function(k) {
    var key = normalizeTerm(k.text);
    if (!key) return;
    if (!idx[key]) idx[key] = {};
    idx[key][k.adGroupId] = true;
  });
  return idx;
}

function buildReport(termRows, keywordRows, campaignRows, window, config) {
  var terms = aggregateTerms(termRows);
  var kwIdx = keywordIndex(keywordRows);

  var campaignCost = 0, campaignConv = 0;
  campaignRows.forEach(function(c) { campaignCost += c.costMicros; campaignConv += c.conversions; });
  var reportCost = 0;
  termRows.forEach(function(r) { reportCost += r.costMicros; });

  var accountCpa = campaignConv > 0 ? campaignCost / 1e6 / campaignConv : 0;
  var referenceCpa = config.referenceCpa > 0 ? config.referenceCpa : accountCpa;
  var referenceSource = config.referenceCpa > 0 ? 'configured' : 'account';
  var visibleSharePct = campaignCost > 0 ? round1(100 * reportCost / campaignCost) : 0;

  var out = [];
  var counts = { harvest: 0, keyword_elsewhere: 0, cpa_above_tolerance: 0, already_handled: 0, below_threshold: 0 };

  Object.keys(terms).sort().forEach(function(key) {
    var t = terms[key];
    var cost = t.costMicros / 1e6;
    var handled = t.statuses.ADDED || t.statuses.EXCLUDED || t.statuses.ADDED_EXCLUDED;
    if (handled) { counts.already_handled++; return; }
    if (t.conversions < config.minConversions || cost < config.minTermCost) { counts.below_threshold++; return; }

    var cpa = cost / t.conversions;
    var multiple = referenceCpa > 0 ? cpa / referenceCpa : null;
    var groups = Object.keys(t.adGroups).map(function(k) { return t.adGroups[k]; });
    groups.sort(function(a, b) { return b.conversions - a.conversions || a.adGroupName.localeCompare(b.adGroupName); });
    var top = groups[0];

    var existing = kwIdx[key] ? Object.keys(kwIdx[key]) : [];
    var tier;
    if (referenceCpa > 0 && cpa > referenceCpa * config.maxCpaMultiple) {
      tier = 'cpa_above_tolerance';
    } else if (existing.length) {
      tier = 'keyword_elsewhere';
    } else {
      tier = 'harvest';
    }
    counts[tier]++;

    out.push({
      tier: tier,
      searchTerm: key,
      conversions: round2(t.conversions),
      cost: round2(cost),
      cpa: round2(cpa),
      cpaVsReference: multiple === null ? '' : round2(multiple),
      conversionValue: round2(t.conversionsValue),
      suggestedCampaign: top.campaignName,
      suggestedAdGroup: top.adGroupName,
      suggestedMatch: 'exact',
      servedInAdGroups: groups.length,
      existingKeywordIn: existing.length,
    });
  });

  var order = { harvest: 0, keyword_elsewhere: 1, cpa_above_tolerance: 2 };
  out.sort(function(a, b) {
    return order[a.tier] - order[b.tier] || b.conversions - a.conversions || a.cpa - b.cpa ||
      a.searchTerm.localeCompare(b.searchTerm);
  });

  var summary = {
    termsRead: Object.keys(terms).length,
    harvestCount: counts.harvest,
    keywordElsewhereCount: counts.keyword_elsewhere,
    cpaAboveToleranceCount: counts.cpa_above_tolerance,
    alreadyHandledCount: counts.already_handled,
    belowThresholdCount: counts.below_threshold,
    referenceCpa: round2(referenceCpa),
    referenceSource: referenceSource,
    visibleCostSharePct: visibleSharePct,
    lowVisibility: visibleSharePct < config.minVisibleCostSharePct,
  };

  var heartbeat = 'Ran ' + window.start + '..' + window.end + '. ' + summary.termsRead +
    ' search terms read, ' + summary.harvestCount + ' to review, reference CPA ' + summary.referenceCpa +
    ' (' + referenceSource + '), ' + visibleSharePct + '% of Search cost visible in the search terms report. ' +
    'Read-only: nothing was changed.';

  return { window: window, summary: summary, heartbeat: heartbeat, terms: out };
}

function formatReportLines(report, maxRows) {
  var lines = ['Converting search-term harvest queue (read-only)', report.heartbeat, ''];
  if (report.summary.lowVisibility) {
    lines.push('WARNING: only ' + report.summary.visibleCostSharePct + '% of Search cost appears in the search terms report. ' +
      'Google hides low-volume queries, so converting terms may be missing from this list.', '');
  }
  if (!report.summary.termsRead) {
    lines.push('No search terms returned for enabled Search campaigns in this window.');
    return lines;
  }
  if (!report.terms.length) {
    lines.push('No converting term cleared the thresholds this run.');
    return lines;
  }
  report.terms.slice(0, maxRows).forEach(function(t) {
    var cpaNote = t.cpaVsReference === '' ? '' : ' (' + t.cpaVsReference + 'x reference)';
    lines.push('[' + t.tier + '] "' + t.searchTerm + '": ' + t.conversions + ' conv, cost ' + t.cost +
      ', CPA ' + t.cpa + cpaNote + '. Top ad group: ' + t.suggestedCampaign + ' / ' + t.suggestedAdGroup +
      (t.existingKeywordIn ? '. Already a keyword in ' + t.existingKeywordIn + ' ad group(s)' : ''));
  });
  if (report.terms.length > maxRows) {
    lines.push('Omitted ' + (report.terms.length - maxRows) + ' lower-priority terms.');
  }
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, computeWindow: computeWindow, mapTermRow: mapTermRow,
    mapKeywordRow: mapKeywordRow, mapCampaignRow: mapCampaignRow, normalizeTerm: normalizeTerm,
    buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
