/**
 * Google Ads keyword waste review queue
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Reads keyword-level performance for enabled Search campaigns over a recent
 * window and lists the keywords that took real clicks and real money without
 * converting, or converted at a cost far above their own campaign's CPA. Each
 * keyword is judged against its own campaign's cost per conversion, so a
 * cheap-lead campaign and an expensive-lead campaign are not held to one
 * account-wide figure. The list is a review queue, not a verdict: a keyword
 * with clicks and no conversions is as often a landing page, ad or match type
 * problem as a bad keyword.
 *
 * It never pauses a keyword, edits a bid, changes a match type or adds a
 * negative. Preview covers every AdsApp call below, but email still sends and
 * the Sheet still writes during a preview if CONFIG.emailAddress or
 * CONFIG.sheetUrl are set, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing qualified, so a silent schedule means something broke.
 */

var CONFIG = {
  windowDays: 30,                  // Length of the keyword performance window.
  endOffsetDays: 1,                // 1 = window ends yesterday. Raise to your conversion lag to judge on settled data.
  minClicks: 100,                  // A keyword needs at least this many clicks in the window to be judged.
  minCostCpaMultiple: 2,           // A zero-conversion keyword must have cost at least this multiple of its reference CPA.
  expensiveCpaMultiple: 2.5,       // A converting keyword is flagged when its cost per conversion exceeds this multiple.
  minCampaignConversions: 15,      // A campaign needs this many conversions to serve as its own reference; else the account CPA is used.
  referenceCpa: 0,                 // Account currency. 0 = derive from the campaign (or the account) over the same window.
  maxRowsToLog: 100,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

var FIRST_CHECKS = 'Before pausing: conversion tracking healthy for this campaign, the landing page and ad for the ' +
  'ad group, whether the keyword is new, what the search terms behind it look like, and whether the bidding strategy ' +
  'is already holding it back.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var keywordRows = fetchKeywordRows(window).map(mapKeywordRow);
  var campaignRows = fetchCampaignRows(window).map(mapCampaignRow);

  var report = buildReport(keywordRows, campaignRows, window, CONFIG);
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

function fetchKeywordRows(window) {
  var query = [
    'SELECT',
    '  campaign.id, campaign.name, campaign.bidding_strategy_type,',
    '  ad_group.id, ad_group.name,',
    '  ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type,',
    '  metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions',
    'FROM keyword_view',
    "WHERE campaign.advertising_channel_type = 'SEARCH'",
    "AND campaign.status = 'ENABLED'",
    "AND ad_group.status = 'ENABLED'",
    "AND ad_group_criterion.status = 'ENABLED'",
    'AND ad_group_criterion.negative = FALSE',
    'AND metrics.clicks > 0',
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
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
  var subject = 'Keyword waste review queue: ' + report.keywords.length + ' to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'tier', 'campaign', 'adGroup', 'keyword', 'matchType', 'clicks', 'cost', 'conversions',
    'costPerConversion', 'referenceCpa', 'referenceSource', 'cpaVsReference', 'shareOfSearchCostPct', 'bidStrategy',
  ];
  var body = report.keywords.map(function(k) {
    return [
      k.tier, k.campaign, k.adGroup, k.keyword, k.matchType, k.clicks, k.cost, k.conversions,
      k.costPerConversion, k.referenceCpa, k.referenceSource, k.cpaVsReference, k.shareOfSearchCostPct, k.bidStrategy,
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

function mapKeywordRow(row) {
  var c = row.campaign || {};
  var g = row.adGroup || {};
  var crit = row.adGroupCriterion || {};
  var kw = crit.keyword || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '', bidStrategy: c.biddingStrategyType || '',
    adGroupId: String(g.id), adGroupName: g.name || '',
    criterionId: String(crit.criterionId), text: kw.text || '', matchType: kw.matchType || '',
    impressions: Number(m.impressions || 0),
    clicks: Number(m.clicks || 0),
    costMicros: Number(m.costMicros || 0),
    conversions: Number(m.conversions || 0),
  };
}

function mapCampaignRow(row) {
  var c = row.campaign || {};
  var m = row.metrics || {};
  return { campaignId: String(c.id), costMicros: Number(m.costMicros || 0), conversions: Number(m.conversions || 0) };
}

function round1(value) { return Math.round(value * 10) / 10; }
function round2(value) { return Math.round(value * 100) / 100; }

/** One record per ad group keyword (campaign + ad group + criterion), summed over date rows. */
function aggregateKeywords(rows) {
  var byKey = {};
  rows.forEach(function(r) {
    var key = r.campaignId + '|' + r.adGroupId + '|' + r.criterionId;
    var k = byKey[key];
    if (!k) {
      k = byKey[key] = {
        campaignId: r.campaignId, campaign: r.campaignName, bidStrategy: r.bidStrategy,
        adGroup: r.adGroupName, keyword: r.text, matchType: r.matchType,
        impressions: 0, clicks: 0, costMicros: 0, conversions: 0,
      };
    }
    k.impressions += r.impressions;
    k.clicks += r.clicks;
    k.costMicros += r.costMicros;
    k.conversions += r.conversions;
  });
  return byKey;
}

function buildReport(keywordRows, campaignRows, window, config) {
  var keywords = aggregateKeywords(keywordRows);

  var byCampaign = {};
  var accountCost = 0, accountConv = 0;
  campaignRows.forEach(function(c) {
    var t = byCampaign[c.campaignId] || (byCampaign[c.campaignId] = { costMicros: 0, conversions: 0 });
    t.costMicros += c.costMicros;
    t.conversions += c.conversions;
    accountCost += c.costMicros;
    accountConv += c.conversions;
  });
  var accountCpa = accountConv > 0 ? accountCost / 1e6 / accountConv : 0;

  var out = [];
  var counts = { waste_review: 0, expensive_converter: 0, below_threshold: 0, healthy: 0, no_reference: 0 };
  var flaggedCostMicros = 0;
  var usedOwnCampaign = 0, usedAccount = 0, usedConfigured = 0;

  Object.keys(keywords).sort().forEach(function(key) {
    var k = keywords[key];
    var camp = byCampaign[k.campaignId] || { costMicros: 0, conversions: 0 };
    var ref, source;
    if (config.referenceCpa > 0) { ref = config.referenceCpa; source = 'configured'; }
    else if (camp.conversions >= config.minCampaignConversions) { ref = camp.costMicros / 1e6 / camp.conversions; source = 'campaign'; }
    else if (accountCpa > 0) { ref = accountCpa; source = 'account'; }
    else { ref = 0; source = 'none'; }

    if (!(ref > 0)) { counts.no_reference++; return; }
    if (k.clicks < config.minClicks) { counts.below_threshold++; return; }

    var cost = k.costMicros / 1e6;
    var tier = null;
    if (k.conversions === 0) {
      if (cost >= ref * config.minCostCpaMultiple) tier = 'waste_review';
    } else if (cost / k.conversions > ref * config.expensiveCpaMultiple) {
      tier = 'expensive_converter';
    }
    if (!tier) {
      if (k.conversions === 0) counts.below_threshold++; else counts.healthy++;
      return;
    }
    counts[tier]++;
    flaggedCostMicros += k.costMicros;
    if (source === 'campaign') usedOwnCampaign++; else if (source === 'account') usedAccount++; else usedConfigured++;
    var cpc = k.conversions > 0 ? cost / k.conversions : null;
    out.push({
      tier: tier,
      campaign: k.campaign,
      adGroup: k.adGroup,
      keyword: k.keyword,
      matchType: k.matchType,
      clicks: k.clicks,
      cost: round2(cost),
      conversions: round2(k.conversions),
      costPerConversion: cpc === null ? '' : round2(cpc),
      referenceCpa: round2(ref),
      referenceSource: source,
      cpaVsReference: cpc === null ? '' : round2(cpc / ref),
      shareOfSearchCostPct: accountCost > 0 ? round1(100 * k.costMicros / accountCost) : 0,
      bidStrategy: k.bidStrategy,
    });
  });

  var order = { waste_review: 0, expensive_converter: 1 };
  out.sort(function(a, b) {
    return order[a.tier] - order[b.tier] || b.cost - a.cost ||
      a.campaign.localeCompare(b.campaign) || a.keyword.localeCompare(b.keyword);
  });

  var summary = {
    keywordsRead: Object.keys(keywords).length,
    wasteCount: counts.waste_review,
    expensiveCount: counts.expensive_converter,
    belowThresholdCount: counts.below_threshold,
    healthyCount: counts.healthy,
    noReferenceCount: counts.no_reference,
    flaggedCostSharePct: accountCost > 0 ? round1(100 * flaggedCostMicros / accountCost) : 0,
    accountCpa: round2(accountCpa),
    referenceFromCampaign: usedOwnCampaign,
    referenceFromAccount: usedAccount,
    referenceConfigured: usedConfigured,
    trackingCheckFirst: !(config.referenceCpa > 0) && accountConv === 0 && accountCost > 0,
  };

  var heartbeat = 'Ran ' + window.start + '..' + window.end + '. ' + summary.keywordsRead +
    ' keywords read, ' + out.length + ' to review (' + summary.flaggedCostSharePct + '% of Search cost), ' +
    'account CPA ' + summary.accountCpa + ', ' + summary.noReferenceCount + ' keywords without a reference CPA. ' +
    'Read-only: nothing was changed.';

  return { window: window, summary: summary, heartbeat: heartbeat, keywords: out };
}

function formatReportLines(report, maxRows) {
  var lines = ['Keyword waste review queue (read-only)', report.heartbeat, ''];
  if (report.summary.trackingCheckFirst) {
    lines.push('NO KEYWORDS FLAGGED: Search campaigns spent money but recorded no conversions, so there is no reference ' +
      'CPA to judge keywords against. Check conversion tracking first, or set CONFIG.referenceCpa.', '');
    return lines;
  }
  if (!report.summary.keywordsRead) {
    lines.push('No keyword rows returned for enabled Search campaigns in this window.');
    return lines;
  }
  if (!report.keywords.length) {
    lines.push('No keyword cleared the thresholds this run.');
    return lines;
  }
  report.keywords.slice(0, maxRows).forEach(function(k) {
    var extra = k.tier === 'expensive_converter'
      ? ', ' + k.costPerConversion + ' per conversion (' + k.cpaVsReference + 'x reference)' : '';
    lines.push('[' + k.tier + '] ' + k.campaign + ' > ' + k.adGroup + ' > "' + k.keyword + '" (' + k.matchType + '): ' +
      k.clicks + ' clicks, cost ' + k.cost + ', ' + k.conversions + ' conv' + extra +
      ', reference ' + k.referenceCpa + ' (' + k.referenceSource + '), ' + k.bidStrategy);
  });
  if (report.keywords.length > maxRows) {
    lines.push('Omitted ' + (report.keywords.length - maxRows) + ' lower-priority keywords.');
  }
  if (report.summary.referenceFromAccount > 0) {
    lines.push('', report.summary.referenceFromAccount + ' flagged keyword(s) sit in campaigns with too few conversions to ' +
      'serve as their own reference, so they were judged against the account CPA.');
  }
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, computeWindow: computeWindow, mapKeywordRow: mapKeywordRow,
    mapCampaignRow: mapCampaignRow, buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
