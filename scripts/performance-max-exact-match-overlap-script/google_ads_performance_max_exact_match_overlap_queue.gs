/**
 * Performance Max exact-match overlap queue
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Google's help pages say that when a search is identical to an eligible exact
 * match keyword in a Search campaign, the Search campaign is preferred over
 * Performance Max. So when Performance Max spends on a term you already hold as
 * an exact match keyword, something usually stopped the keyword from serving.
 *
 * The script lists the search terms Performance Max paid for, matches them to
 * the keywords in your Search campaigns, and names the visible reason:
 *   exact_cannot_serve    the exact keyword is paused, disapproved or marked low search volume
 *   exact_budget_limited  the exact keyword can serve, but its campaign runs out of budget
 *   exact_eligible        nothing visible blocks it: compare targeting, schedule and Ad Rank
 *   text_held_not_exact   you hold the text as phrase or broad only, so the exact rule does not apply
 * It also compares cost per conversion on the same term in both campaign types.
 *
 * Preview covers every AdsApp call below, but email still sends and the Sheet
 * still writes during a preview if CONFIG.emailAddress or CONFIG.sheetUrl are
 * set, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing overlaps.
 */

var CONFIG = {
  windowDays: 30,                  // Length of the window.
  endOffsetDays: 3,                // Window ends this many days ago, so recent conversions can arrive.
  minPmaxCost: 20,                 // Performance Max must have spent at least this much (account currency) on the term.
  budgetLostSharePct: 10,          // Search impression share lost to budget at or above this counts as budget limited.
  minConversions: 2,               // Both sides need this many conversions before their CPAs are compared.
  cpaGapPct: 25,                   // One side is called cheaper when the other costs at least this % more per conversion.
  maxRowsToLog: 50,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview; use an empty Sheet.
};

var FIRST_CHECKS = 'Before acting: fix the reason in the row first and add a Performance Max negative last. A negative added while the ' +
  'exact keyword cannot serve can leave you with no ad on that search. Keyword status and budget status are read as they are today, ' +
  'while the spend covers the whole window, so check the change history for a keyword added or unpaused inside it. This report changes nothing.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var campaigns = runSearch(campaignQuery(window)).map(mapCampaignRow);
  var terms = runSearch(termQuery(window)).map(mapTermRow);
  var keywords = runSearch(keywordQuery()).map(mapKeywordRow);

  var report = buildReport(campaigns, terms, keywords, window, CONFIG);
  formatReportLines(report, CONFIG.maxRowsToLog).forEach(function(line) { Logger.log(line); });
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

function campaignQuery(window) {
  return [
    'SELECT campaign.id, campaign.name, campaign.advertising_channel_type, campaign.primary_status_reasons,',
    'campaign.shopping_setting.merchant_id, metrics.cost_micros, metrics.search_budget_lost_impression_share',
    'FROM campaign',
    "WHERE campaign.advertising_channel_type IN ('PERFORMANCE_MAX', 'SEARCH')",
    "AND campaign.status = 'ENABLED'",
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
}

// No keyword segment here: Google's reference says keyword segments drop Performance Max rows from this view.
function termQuery(window) {
  return [
    'SELECT campaign.id, campaign.name, campaign.advertising_channel_type, campaign_search_term_view.search_term,',
    'metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions',
    'FROM campaign_search_term_view',
    "WHERE campaign.advertising_channel_type IN ('PERFORMANCE_MAX', 'SEARCH')",
    "AND campaign.status = 'ENABLED'",
    'AND metrics.clicks > 0',
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
}

function keywordQuery() {
  return [
    'SELECT campaign.id, campaign.name, campaign.status, ad_group.id, ad_group.name, ad_group.status,',
    'ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type,',
    'ad_group_criterion.status, ad_group_criterion.approval_status, ad_group_criterion.system_serving_status',
    'FROM ad_group_criterion',
    "WHERE ad_group_criterion.type = 'KEYWORD'",
    'AND ad_group_criterion.negative = FALSE',
    "AND campaign.advertising_channel_type = 'SEARCH'",
    "AND campaign.status IN ('ENABLED', 'PAUSED')",
    "AND ad_group.status IN ('ENABLED', 'PAUSED')",
    "AND ad_group_criterion.status IN ('ENABLED', 'PAUSED')",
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

function sendEmail(report, address, accountName) {
  var subject = 'Performance Max on your exact keywords: ' + report.rows.length + ' terms to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 25).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'tier', 'term', 'reason', 'pmaxCampaigns', 'pmaxClicks', 'pmaxCost', 'pmaxConversions', 'pmaxCpa', 'searchClicks', 'searchCost',
    'searchConversions', 'searchCpa', 'comparison', 'keywordLocation', 'feedLinked', 'nextStep',
  ];
  var body = report.rows.map(function(r) {
    return headers.map(function(h) { return r[h] === null || r[h] === undefined ? '' : r[h]; });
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
  var d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  return d.toISOString().slice(0, 10);
}

function computeWindow(todayYmd, config) {
  var end = addDaysYmd(todayYmd, -config.endOffsetDays);
  return { start: addDaysYmd(end, -(config.windowDays - 1)), end: end };
}

function normalizeTerm(text) {
  return String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function round2(value) { return Math.round(value * 100) / 100; }

function mapCampaignRow(row) {
  var c = row.campaign || {};
  var m = row.metrics || {};
  var lost = m.searchBudgetLostImpressionShare;
  var merchant = (c.shoppingSetting || {}).merchantId;
  return {
    id: String(c.id), name: c.name || '', channel: String(c.advertisingChannelType || ''),
    statusReasons: c.primaryStatusReasons || [], hasFeed: !!merchant && String(merchant) !== '0',
    cost: Number(m.costMicros || 0) / 1e6,
    budgetLostPct: lost === undefined || lost === null ? null : round2(100 * Number(lost)),
  };
}

function mapTermRow(row) {
  var c = row.campaign || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '', channel: String(c.advertisingChannelType || ''),
    term: normalizeTerm((row.campaignSearchTermView || {}).searchTerm),
    clicks: Number(m.clicks || 0), cost: Number(m.costMicros || 0) / 1e6, conversions: Number(m.conversions || 0),
  };
}

function mapKeywordRow(row) {
  var c = row.campaign || {};
  var g = row.adGroup || {};
  var k = row.adGroupCriterion || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '', campaignStatus: String(c.status || ''),
    adGroupName: g.name || '', adGroupStatus: String(g.status || ''),
    text: normalizeTerm((k.keyword || {}).text), matchType: String((k.keyword || {}).matchType || ''),
    status: String(k.status || ''), approval: String(k.approvalStatus || ''), serving: String(k.systemServingStatus || ''),
  };
}

/** The first thing that stops this keyword from serving, or '' when nothing visible does. */
function keywordBlock(k) {
  if (k.campaignStatus !== 'ENABLED') return 'campaign paused';
  if (k.adGroupStatus !== 'ENABLED') return 'ad group paused';
  if (k.status !== 'ENABLED') return 'keyword paused';
  if (k.approval === 'DISAPPROVED') return 'keyword disapproved';
  if (k.serving === 'RARELY_SERVED') return 'low search volume';
  return '';
}

function budgetReason(campaign, config) {
  if (!campaign) return '';
  if (campaign.budgetLostPct !== null && campaign.budgetLostPct >= config.budgetLostSharePct) {
    return 'campaign lost ' + campaign.budgetLostPct + '% of Search impressions to budget';
  }
  return campaign.statusReasons.indexOf('BUDGET_CONSTRAINED') !== -1 ? 'campaign is marked budget constrained' : '';
}

function emptySide() { return { clicks: 0, cost: 0, conversions: 0, campaigns: {} }; }

function unique(list) { return list.filter(function(x, i) { return list.indexOf(x) === i; }); }

function where(k) { return k.campaignName + ' > ' + k.adGroupName; }

function classify(held, campaignsById, config) {
  var exact = held.filter(function(k) { return k.matchType === 'EXACT'; });
  if (exact.length) {
    var usable = exact.filter(function(k) { return !keywordBlock(k); });
    if (!usable.length) {
      return { tier: 'exact_cannot_serve', reason: unique(exact.map(keywordBlock)).join(', '), keywords: exact };
    }
    var free = usable.filter(function(k) { return !budgetReason(campaignsById[k.campaignId], config); });
    if (!free.length) {
      return {
        tier: 'exact_budget_limited', keywords: usable,
        reason: unique(usable.map(function(k) { return budgetReason(campaignsById[k.campaignId], config); })).join(', '),
      };
    }
    return { tier: 'exact_eligible', reason: 'no visible block', keywords: free };
  }
  var loose = held.filter(function(k) { return !keywordBlock(k); });
  if (loose.length) {
    return {
      tier: 'text_held_not_exact', keywords: loose,
      reason: 'held as ' + unique(loose.map(function(k) { return k.matchType.toLowerCase(); })).sort().join(' and ') + ' only',
    };
  }
  return null;
}

function compareSides(pmax, search, config) {
  var pCpa = pmax.conversions > 0 ? pmax.cost / pmax.conversions : null;
  var sCpa = search.conversions > 0 ? search.cost / search.conversions : null;
  var gap = 1 + config.cpaGapPct / 100;
  var searchEnough = search.conversions >= config.minConversions;
  if (searchEnough && pmax.conversions === 0 && pmax.cost >= gap * sCpa) return 'search_cheaper';
  if (!searchEnough || pmax.conversions < config.minConversions) return 'not_compared';
  if (pCpa >= gap * sCpa) return 'search_cheaper';
  if (sCpa >= gap * pCpa) return 'pmax_cheaper';
  return 'similar';
}

var NEXT_STEPS = {
  exact_cannot_serve: 'Confirm the block was intended. If not, clear it and let the keyword serve before any Performance Max negative',
  exact_budget_limited: 'Decide whether this campaign should get more budget; a negative alone will not make it serve',
  exact_eligible: 'Compare locations, languages, ad schedule and devices with the Performance Max campaign, then check whether the keyword was added inside the window',
  text_held_not_exact: 'Add the term as an exact match keyword if Search should own it',
};

// Google sets and clears this status itself, so there is nothing to unpause.
var LOW_VOLUME_STEP = 'Google clears this status when searches pick up. Leave the term with Performance Max, or cover it with a phrase match keyword';

function buildReport(campaigns, terms, keywords, window, config) {
  var campaignsById = {};
  var pmaxCost = 0;
  campaigns.forEach(function(c) {
    campaignsById[c.id] = c;
    if (c.channel === 'PERFORMANCE_MAX') pmaxCost += c.cost;
  });

  var pmaxTerms = {};
  var searchTerms = {};
  var visiblePmaxCost = 0;
  terms.forEach(function(t) {
    if (!t.term) return;
    var isPmax = t.channel === 'PERFORMANCE_MAX';
    var bucket = isPmax ? pmaxTerms : searchTerms;
    var side = bucket[t.term] || (bucket[t.term] = emptySide());
    side.clicks += t.clicks;
    side.cost += t.cost;
    side.conversions += t.conversions;
    side.campaigns[t.campaignId] = t.campaignName;
    if (isPmax) visiblePmaxCost += t.cost;
  });

  var keywordsByText = {};
  keywords.forEach(function(k) { (keywordsByText[k.text] || (keywordsByText[k.text] = [])).push(k); });

  var rows = [];
  var notHeld = { terms: 0, cost: 0 };
  var belowFloor = 0;
  Object.keys(pmaxTerms).forEach(function(term) {
    var p = pmaxTerms[term];
    if (p.cost < config.minPmaxCost) { belowFloor++; return; }
    var match = classify(keywordsByText[term] || [], campaignsById, config);
    if (!match) { notHeld.terms++; notHeld.cost += p.cost; return; }
    var s = searchTerms[term] || emptySide();
    var comparison = compareSides(p, s, config);
    var pmaxIds = Object.keys(p.campaigns);
    rows.push({
      tier: match.tier, term: term, reason: match.reason,
      pmaxCampaigns: pmaxIds.map(function(id) { return p.campaigns[id]; }).join(', '),
      pmaxClicks: p.clicks, pmaxCost: round2(p.cost), pmaxConversions: round2(p.conversions),
      pmaxCpa: p.conversions > 0 ? round2(p.cost / p.conversions) : null,
      searchClicks: s.clicks, searchCost: round2(s.cost), searchConversions: round2(s.conversions),
      searchCpa: s.conversions > 0 ? round2(s.cost / s.conversions) : null,
      comparison: comparison, keywordLocation: unique(match.keywords.map(where)).join('; '),
      feedLinked: pmaxIds.some(function(id) { return campaignsById[id] && campaignsById[id].hasFeed; }),
      nextStep: comparison === 'pmax_cheaper'
        ? 'Performance Max converts this term at a lower cost: check lead or order quality before moving it'
        : match.reason === 'low search volume' ? LOW_VOLUME_STEP : NEXT_STEPS[match.tier],
    });
  });
  rows.sort(function(a, b) { return (b.pmaxCost - a.pmaxCost) || (a.term < b.term ? -1 : 1); });

  var byTier = {};
  Object.keys(NEXT_STEPS).forEach(function(tier) {
    var inTier = rows.filter(function(r) { return r.tier === tier; });
    byTier[tier] = {
      terms: inTier.length,
      cost: round2(inTier.reduce(function(sum, r) { return sum + r.pmaxCost; }, 0)),
      conversions: round2(inTier.reduce(function(sum, r) { return sum + r.pmaxConversions; }, 0)),
    };
  });
  var summary = {
    pmaxCampaigns: campaigns.filter(function(c) { return c.channel === 'PERFORMANCE_MAX'; }).length,
    pmaxCost: round2(pmaxCost), visibleTermCost: round2(visiblePmaxCost),
    visibleTermPct: pmaxCost > 0 ? round2(100 * visiblePmaxCost / pmaxCost) : null,
    pmaxTerms: Object.keys(pmaxTerms).length, belowFloor: belowFloor,
    notHeldTerms: notHeld.terms, notHeldCost: round2(notHeld.cost), keywordsRead: keywords.length, byTier: byTier,
  };
  var overlapCost = round2(rows.reduce(function(sum, r) { return sum + r.pmaxCost; }, 0));
  summary.overlapCost = overlapCost;

  var notes = [];
  if (!summary.pmaxCampaigns) notes.push('No enabled Performance Max campaign had data in the window.');
  else if (!summary.pmaxTerms) notes.push('Performance Max spent, but no search term came back. Check the search terms report in the interface before reading this as no overlap.');
  if (!keywords.length) notes.push('No Search keywords were read, so nothing could be matched.');
  if (rows.some(function(r) { return r.feedLinked; })) {
    notes.push('Rows marked "feed" come from a campaign with a product feed. Part of that spend can be Shopping ads, which can show beside a text ad, so a keyword fix may not move all of it.');
  }

  return {
    window: window, summary: summary, rows: rows, notes: notes, firstChecks: FIRST_CHECKS,
    heartbeat: 'Ran ' + window.start + '..' + window.end + '. ' + summary.pmaxTerms + ' Performance Max search terms with clicks read, ' +
      rows.length + ' also held as Search keywords (Performance Max cost ' + overlapCost + '): ' +
      byTier.exact_cannot_serve.terms + ' exact but cannot serve, ' + byTier.exact_budget_limited.terms + ' exact but budget limited, ' +
      byTier.exact_eligible.terms + ' exact with no visible block, ' + byTier.text_held_not_exact.terms + ' held as phrase or broad only. ' +
      'Visible terms cover ' + (summary.visibleTermPct === null ? 'n/a' : summary.visibleTermPct + '%') +
      ' of Performance Max cost; the rest is other channels and terms Google does not show. Read-only: nothing was changed.',
  };
}

function formatReportLines(report, maxRows) {
  var lines = [report.heartbeat];
  report.notes.forEach(function(n) { lines.push('Note: ' + n); });
  lines.push('');
  report.rows.slice(0, maxRows).forEach(function(r) {
    lines.push('[' + r.tier + '] "' + r.term + '" | ' + r.reason + ' | PMax: cost ' + r.pmaxCost + ', ' + r.pmaxClicks + ' clicks, ' +
      r.pmaxConversions + ' conv, CPA ' + (r.pmaxCpa === null ? 'n/a' : r.pmaxCpa) + ' | Search: cost ' + r.searchCost + ', ' +
      r.searchConversions + ' conv, CPA ' + (r.searchCpa === null ? 'n/a' : r.searchCpa) + ' | ' + r.comparison +
      ' | keyword in: ' + r.keywordLocation + (r.feedLinked ? ' | feed' : '') + ' | Next: ' + r.nextStep);
  });
  if (report.rows.length > maxRows) lines.push('... ' + (report.rows.length - maxRows) + ' more terms (see the Sheet).');
  if (!report.rows.length) lines.push('No Performance Max search term above the cost floor matches a Search keyword.');
  lines.push(report.summary.notHeldTerms + ' more terms (cost ' + report.summary.notHeldCost + ') match no live Search keyword; ' +
    report.summary.belowFloor + ' were under the cost floor.');
  lines.push('');
  lines.push(report.firstChecks);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    CONFIG: CONFIG, computeWindow: computeWindow, mapCampaignRow: mapCampaignRow, mapTermRow: mapTermRow, mapKeywordRow: mapKeywordRow,
    buildReport: buildReport, formatReportLines: formatReportLines, campaignQuery: campaignQuery, termQuery: termQuery, keywordQuery: keywordQuery,
  };
}
