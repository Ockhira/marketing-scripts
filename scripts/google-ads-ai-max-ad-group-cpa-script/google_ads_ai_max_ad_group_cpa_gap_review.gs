/**
 * AI Max ad group CPA gap review
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * AI Max for Search adds searches your keywords did not match. The campaign
 * average mixes ad groups where that pays with ad groups where it does not,
 * and search term matching can be switched off one ad group at a time. This
 * script compares, inside each ad group, the cost per conversion of AI Max
 * matches with the cost per conversion of the keywords' own matches:
 *   costs_more   AI Max conversions cost at least 25% more than the baseline
 *   costs_less   the baseline costs at least 25% more than AI Max
 *   in_line      in between
 *   too_early    AI Max has not spent enough to buy five conversions at the baseline
 *   no_baseline  the keywords have too few conversions to compare with
 * It also shows how much AI Max cost landed on terms you already hold as
 * keywords, and which AI Max route (broad expansion or keywordless) overspent.
 *
 * Preview covers every AdsApp call below, but email still sends and the Sheet
 * still writes during a preview if CONFIG.emailAddress or CONFIG.sheetUrl are
 * set, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when no ad group stands out.
 */

var CONFIG = {
  windowDays: 30,                  // Length of the window.
  endOffsetDays: 3,                // Window ends this many days ago, so recent conversions can arrive.
  minBaselineConversions: 10,      // Keyword conversions needed before an ad group (or its campaign) sets the baseline.
  minExpectedConversions: 5,       // AI Max is judged once it has, or has paid for, this many conversions.
  cpaGapPct: 25,                   // Gap that counts as costing more or less.
  heldSharePct: 50,                // At or above this share of AI Max cost on terms you hold, the next step changes.
  maxRowsToLog: 50,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview; use an empty Sheet.
};

var FIRST_CHECKS = 'Before acting: read the AI Max search terms in the ad group. Google hides low-volume terms, so the costs here are lower than the ' +
  'ad group totals. Switching search term matching off also gives up the searches that did convert. This report changes nothing.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var adGroups = runSearch(adGroupQuery(window)).map(mapAdGroupRow);
  var terms = adGroups.length ? runSearch(termQuery(window)).map(mapTermRow) : [];
  var keywords = adGroups.length ? runSearch(keywordQuery()).map(mapKeywordRow) : [];

  var report = buildReport(adGroups, terms, keywords, window, CONFIG);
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

function scopeClauses(window) {
  return [
    "WHERE campaign.advertising_channel_type = 'SEARCH'",
    "AND campaign.status = 'ENABLED'",
    'AND campaign.ai_max_setting.enable_ai_max = TRUE',
    "AND ad_group.status = 'ENABLED'",
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ];
}

function adGroupQuery(window) {
  return [
    'SELECT campaign.id, campaign.name, ad_group.id, ad_group.name,',
    'ad_group.ai_max_ad_group_setting.disable_search_term_matching, metrics.cost_micros, metrics.conversions',
    'FROM ad_group',
  ].concat(scopeClauses(window)).join(' ');
}

function termQuery(window) {
  return [
    'SELECT campaign.id, ad_group.id, search_term_view.search_term, segments.search_term_match_source,',
    'metrics.clicks, metrics.cost_micros, metrics.conversions',
    'FROM search_term_view',
  ].concat(scopeClauses(window)).concat(['AND metrics.clicks > 0']).join(' ');
}

// Every live positive Search keyword in the account, not only those in AI Max campaigns.
function keywordQuery() {
  return [
    'SELECT ad_group_criterion.criterion_id, ad_group_criterion.keyword.text',
    'FROM ad_group_criterion',
    "WHERE ad_group_criterion.type = 'KEYWORD'",
    'AND ad_group_criterion.negative = FALSE',
    "AND campaign.advertising_channel_type = 'SEARCH'",
    "AND campaign.status = 'ENABLED'",
    "AND ad_group.status = 'ENABLED'",
    "AND ad_group_criterion.status = 'ENABLED'",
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
  var subject = 'AI Max: ' + report.summary.byLabel.costs_more + ' ad groups cost more than their keywords (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 25).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'label', 'campaign', 'adGroup', 'keywordCost', 'keywordConversions', 'baselineCpa', 'baselineFrom', 'aiMaxCost', 'aiMaxConversions',
    'aiMaxCpa', 'gapPct', 'overspend', 'broadCost', 'broadConversions', 'keywordlessCost', 'keywordlessConversions', 'heldPct',
    'matchingOff', 'nextStep',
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

function cpaOf(side) { return side.conversions > 0 ? side.cost / side.conversions : null; }

function roundOrNull(value) { return value === null ? null : round2(value); }

function mapAdGroupRow(row) {
  var c = row.campaign || {};
  var g = row.adGroup || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaign: c.name || '', adGroupId: String(g.id), adGroup: g.name || '',
    matchingOff: (g.aiMaxAdGroupSetting || {}).disableSearchTermMatching === true,
    cost: Number(m.costMicros || 0) / 1e6, conversions: Number(m.conversions || 0),
  };
}

var SOURCES = { ADVERTISER_PROVIDED_KEYWORD: 'keyword', AI_MAX_BROAD_MATCH: 'broad', AI_MAX_KEYWORDLESS: 'keywordless' };

function mapTermRow(row) {
  var m = row.metrics || {};
  return {
    adGroupId: String((row.adGroup || {}).id), term: normalizeTerm((row.searchTermView || {}).searchTerm),
    source: SOURCES[(row.segments || {}).searchTermMatchSource] || 'other',
    cost: Number(m.costMicros || 0) / 1e6, conversions: Number(m.conversions || 0),
  };
}

function mapKeywordRow(row) {
  return normalizeTerm(((row.adGroupCriterion || {}).keyword || {}).text);
}

function side() { return { cost: 0, conversions: 0 }; }

function add(target, source) {
  target.cost += source.cost;
  target.conversions += source.conversions;
}

function bucket() {
  return { keyword: side(), ai: side(), broad: side(), keywordless: side(), other: side(), heldCost: 0 };
}

function mergeBucket(target, source) {
  ['keyword', 'ai', 'broad', 'keywordless', 'other'].forEach(function(k) { add(target[k], source[k]); });
  target.heldCost += source.heldCost;
}

/** Compares AI Max with a baseline CPA. Expected = conversions the same cost buys at the baseline. */
function judge(ai, baselineCpa, config) {
  if (ai.cost === 0) return 'no_ai_max';
  if (!baselineCpa) return 'no_baseline';
  var expected = ai.cost / baselineCpa;
  if (Math.max(expected, ai.conversions) < config.minExpectedConversions) return 'too_early';
  var gap = 1 + config.cpaGapPct / 100;
  if (expected >= gap * ai.conversions) return 'costs_more';
  if (ai.conversions >= gap * expected) return 'costs_less';
  return 'in_line';
}

function baselineFor(keywordSide, config) {
  return keywordSide.conversions >= config.minBaselineConversions ? cpaOf(keywordSide) : null;
}

function overspendOf(s, baselineCpa) { return s.cost - s.conversions * baselineCpa; }

function nextStep(label, b, baselineCpa, matchingOff, config) {
  if (matchingOff) return 'Search term matching is already off here, so this is past spend';
  if (label === 'costs_more') {
    if (100 * b.heldCost / b.ai.cost >= config.heldSharePct) {
      return 'Most of this cost is on terms you already hold as keywords: check why those keywords did not take the search before switching anything off';
    }
    return overspendOf(b.keywordless, baselineCpa) > overspendOf(b.broad, baselineCpa)
      ? 'Keywordless matches overspent most: read those terms and the pages they landed on, exclude the wrong pages, then consider switching matching off in this ad group'
      : 'Broad expansion overspent most: read those terms and add negatives, then consider switching matching off in this ad group';
  }
  if (label === 'costs_less') return 'Keep it on, and add the converting terms as keywords';
  if (label === 'in_line') return 'Leave it on';
  if (label === 'too_early') return 'Wait for more spend';
  return 'Too few keyword conversions to compare: judge the search terms by eye';
}

var LABELS = ['costs_more', 'costs_less', 'in_line', 'too_early', 'no_baseline'];

function buildReport(adGroups, terms, keywords, window, config) {
  var held = {};
  keywords.forEach(function(k) { if (k) held[k] = true; });

  var buckets = {};
  terms.forEach(function(t) {
    var b = buckets[t.adGroupId] || (buckets[t.adGroupId] = bucket());
    add(b[t.source], t);
    if (t.source === 'broad' || t.source === 'keywordless') {
      add(b.ai, t);
      if (held.hasOwnProperty(t.term)) b.heldCost += t.cost;
    }
  });

  var total = bucket();
  var accountCost = 0;
  var campaigns = {};
  adGroups.forEach(function(g) {
    var c = campaigns[g.campaignId] || (campaigns[g.campaignId] = { name: g.campaign, bucket: bucket(), labels: {}, overspend: 0 });
    var b = buckets[g.adGroupId] || (buckets[g.adGroupId] = bucket());
    mergeBucket(c.bucket, b);
    mergeBucket(total, b);
    accountCost += g.cost;
  });

  var rows = [];
  adGroups.forEach(function(g) {
    var b = buckets[g.adGroupId];
    if (b.ai.cost === 0) return;
    var c = campaigns[g.campaignId];
    var own = baselineFor(b.keyword, config);
    var baseline = own || baselineFor(c.bucket.keyword, config);
    var label = judge(b.ai, baseline, config);
    var aiCpa = cpaOf(b.ai);
    var overspend = label === 'costs_more' ? overspendOf(b.ai, baseline) : 0;
    c.labels[label] = (c.labels[label] || 0) + 1;
    c.overspend += overspend;
    rows.push({
      label: label, campaign: g.campaign, adGroup: g.adGroup,
      keywordCost: round2(b.keyword.cost), keywordConversions: round2(b.keyword.conversions),
      baselineCpa: roundOrNull(baseline), baselineFrom: baseline === null ? '' : own ? 'ad group' : 'campaign',
      aiMaxCost: round2(b.ai.cost), aiMaxConversions: round2(b.ai.conversions), aiMaxCpa: roundOrNull(aiCpa),
      gapPct: baseline === null || aiCpa === null ? null : round2(100 * (aiCpa / baseline - 1)),
      overspend: round2(overspend),
      broadCost: round2(b.broad.cost), broadConversions: round2(b.broad.conversions),
      keywordlessCost: round2(b.keywordless.cost), keywordlessConversions: round2(b.keywordless.conversions),
      heldPct: round2(100 * b.heldCost / b.ai.cost), matchingOff: g.matchingOff,
      nextStep: nextStep(label, b, baseline, g.matchingOff, config),
    });
  });
  rows.sort(function(a, b) {
    return (LABELS.indexOf(a.label) - LABELS.indexOf(b.label)) || (b.overspend - a.overspend) || (b.aiMaxCost - a.aiMaxCost) ||
      (a.adGroup < b.adGroup ? -1 : 1);
  });

  var campaignRows = Object.keys(campaigns).map(function(id) {
    var c = campaigns[id];
    var baseline = baselineFor(c.bucket.keyword, config);
    return {
      campaign: c.name, label: judge(c.bucket.ai, baseline, config), keywordCpa: roundOrNull(cpaOf(c.bucket.keyword)),
      aiMaxCpa: roundOrNull(cpaOf(c.bucket.ai)), aiMaxCost: round2(c.bucket.ai.cost),
      costsMore: c.labels.costs_more || 0, costsLess: c.labels.costs_less || 0, overspend: round2(c.overspend),
    };
  }).sort(function(a, b) { return (b.overspend - a.overspend) || (a.campaign < b.campaign ? -1 : 1); });

  var byLabel = {};
  LABELS.forEach(function(l) { byLabel[l] = rows.filter(function(r) { return r.label === l; }).length; });
  var visible = total.keyword.cost + total.ai.cost + total.other.cost;
  function sourceRow(s) { return { cost: round2(s.cost), conversions: round2(s.conversions), cpa: roundOrNull(cpaOf(s)) }; }
  var summary = {
    adGroupsRead: adGroups.length, byLabel: byLabel,
    keyword: sourceRow(total.keyword), broad: sourceRow(total.broad), keywordless: sourceRow(total.keywordless), aiMax: sourceRow(total.ai),
    otherCost: round2(total.other.cost), heldCost: round2(total.heldCost),
    heldPct: total.ai.cost > 0 ? round2(100 * total.heldCost / total.ai.cost) : null,
    overspend: round2(rows.reduce(function(sum, r) { return sum + r.overspend; }, 0)),
    adGroupCost: round2(accountCost), visiblePct: accountCost > 0 ? round2(100 * visible / accountCost) : null,
  };

  var notes = [];
  if (!adGroups.length) notes.push('No enabled Search campaign with AI Max switched on had data in the window.');
  else if (!terms.length) notes.push('The ad groups spent, but no search term came back. Check the search terms report in the interface before reading this as no AI Max spend.');
  else if (total.ai.cost === 0) notes.push('Search terms came back, but none was matched by AI Max.');
  if (adGroups.length && !keywords.length) notes.push('No Search keywords were read, so the share on terms you already hold is not reliable.');
  if (total.other.cost > 0) notes.push('Cost of ' + summary.otherCost + ' came from other match sources, such as Dynamic Search Ads, and is left out of the comparison.');
  campaignRows.forEach(function(c) {
    if (c.costsMore && c.label !== 'costs_more') {
      notes.push('"' + c.campaign + '" does not look expensive as a whole (' + c.label + '), but ' + c.costsMore + ' of its ad groups cost more. A campaign-level check would miss this.');
    }
  });

  return {
    window: window, summary: summary, campaigns: campaignRows, rows: rows, notes: notes, firstChecks: FIRST_CHECKS,
    heartbeat: 'Ran ' + window.start + '..' + window.end + '. ' + adGroups.length + ' ad groups in AI Max campaigns read, ' + rows.length +
      ' with AI Max spend: ' + byLabel.costs_more + ' cost more than their keywords (overspend ' + summary.overspend + '), ' +
      byLabel.costs_less + ' cost less, ' + byLabel.in_line + ' in line, ' + byLabel.too_early + ' too early, ' +
      byLabel.no_baseline + ' with no baseline. AI Max cost ' + summary.aiMax.cost + ', of which ' +
      (summary.heldPct === null ? 'n/a' : summary.heldPct + '%') + ' on terms you already hold. Visible terms cover ' +
      (summary.visiblePct === null ? 'n/a' : summary.visiblePct + '%') + ' of ad group cost. Read-only: nothing was changed.',
  };
}

function show(value) { return value === null ? 'n/a' : value; }

function formatReportLines(report, maxRows) {
  var lines = [report.heartbeat];
  report.notes.forEach(function(n) { lines.push('Note: ' + n); });
  lines.push('');
  report.campaigns.forEach(function(c) {
    lines.push('Campaign "' + c.campaign + '": ' + c.label + ' | keyword CPA ' + show(c.keywordCpa) + ' | AI Max CPA ' + show(c.aiMaxCpa) +
      ' | AI Max cost ' + c.aiMaxCost + ' | ad groups costing more ' + c.costsMore + ', less ' + c.costsLess);
  });
  lines.push('');
  report.rows.slice(0, maxRows).forEach(function(r) {
    lines.push('[' + r.label + '] ' + r.campaign + ' > ' + r.adGroup + ' | baseline CPA ' + show(r.baselineCpa) +
      (r.baselineFrom ? ' (' + r.baselineFrom + ')' : '') + ' | AI Max: cost ' + r.aiMaxCost + ', ' + r.aiMaxConversions + ' conv, CPA ' +
      show(r.aiMaxCpa) + ' | overspend ' + r.overspend + ' | broad ' + r.broadCost + '/' + r.broadConversions + ', keywordless ' +
      r.keywordlessCost + '/' + r.keywordlessConversions + ' | already held ' + r.heldPct + '% | Next: ' + r.nextStep);
  });
  if (report.rows.length > maxRows) lines.push('... ' + (report.rows.length - maxRows) + ' more ad groups (see the Sheet).');
  if (!report.rows.length) lines.push('No ad group has visible AI Max spend in the window.');
  lines.push('');
  lines.push(report.firstChecks);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    CONFIG: CONFIG, computeWindow: computeWindow, mapAdGroupRow: mapAdGroupRow, mapTermRow: mapTermRow, mapKeywordRow: mapKeywordRow,
    buildReport: buildReport, formatReportLines: formatReportLines, adGroupQuery: adGroupQuery, termQuery: termQuery, keywordQuery: keywordQuery,
  };
}
