/**
 * Google Ads brand-term leakage queue
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Brand searches that are billed inside non-brand Search campaigns make those
 * campaigns look better than they are: brand clicks convert cheaply, so the
 * campaign CPA blends two different kinds of demand. This script reads each
 * enabled Search campaign's search terms over a window, flags the terms that
 * contain one of YOUR brand terms (or sit one typo away from a single-word
 * brand term), and shows each non-brand campaign's CPA with and without them.
 *
 * Google only reports search terms with enough volume, so the result
 * understates leakage. Each row says how much of the campaign's cost the
 * search-term report actually covers.
 *
 * It never edits a campaign, keyword, negative or budget. Preview covers every
 * AdsApp call below, but email still sends and the Sheet still writes during a
 * preview if CONFIG.emailAddress or CONFIG.sheetUrl are set, so leave both
 * blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing qualified.
 */

var CONFIG = {
  brandTerms: [],                  // REQUIRED. Your brand names and known variants, e.g. ['acme', 'acme shoes']. Empty = the script refuses to judge.
  brandCampaignNameContains: ['brand'], // Campaigns whose name contains any of these are brand campaigns and are skipped.
  windowDays: 28,
  endOffsetDays: 1,                // 1 = window ends yesterday. Raise to your conversion lag to judge on settled data.
  fuzzyMatching: true,             // Also flag single-word brand terms one edit away (misspellings).
  minFuzzyLength: 6,               // Brand words shorter than this are matched exactly only.
  minCampaignCost: 100,            // Ignore non-brand campaigns with less cost than this (account currency).
  minBrandCostSharePct: 5,         // List a campaign when brand terms take at least this share of its search-term cost...
  minBrandClicks: 20,              // ...and at least this many clicks.
  maxRowsToLog: 100,
  maxTermsPerCampaign: 5,          // Top brand terms (by cost) shown per campaign.
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

var FIRST_CHECKS = 'Before acting: confirm the brand list is complete and that the terms shown really are your brand. ' +
  'Fixes sit in your hands: add the brand terms as negative keywords on the non-brand campaign, or apply a brand exclusion list to it, ' +
  'then judge the campaign on its non-brand CPA. This report changes nothing. Google hides low-volume search terms, so the real leakage is at least this large.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var termRows = runSearch(searchTermQuery(window)).map(mapTermRow);
  var campaignRows = runSearch(campaignTotalsQuery(window)).map(mapCampaignRow);

  var report = buildReport(termRows, campaignRows, window, CONFIG);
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
    'SELECT campaign.id, campaign.name, search_term_view.search_term,',
    'metrics.clicks, metrics.cost_micros, metrics.conversions',
    'FROM search_term_view',
    "WHERE campaign.advertising_channel_type = 'SEARCH'",
    "AND campaign.status = 'ENABLED'",
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
}

function campaignTotalsQuery(window) {
  return [
    'SELECT campaign.id, campaign.name,',
    'metrics.clicks, metrics.cost_micros, metrics.conversions',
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
  var subject = 'Brand-term leakage: ' + report.campaigns.length + ' campaigns to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'campaign', 'brandClicks', 'brandCost', 'brandConversions', 'brandCostSharePct', 'reportCoveragePct',
    'reportedCpa', 'nonBrandCpa', 'cpaFlatteringPct', 'topBrandTerms',
  ];
  var body = report.campaigns.map(function(c) {
    return [
      c.campaignName, c.brandClicks, c.brandCost, c.brandConversions, c.brandCostSharePct, c.reportCoveragePct,
      c.reportedCpa, c.nonBrandCpa, c.cpaFlatteringPct, c.topBrandTerms.join('; '),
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
  var v = row.searchTermView || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '', term: String(v.searchTerm || ''),
    clicks: Number(m.clicks || 0), costMicros: Number(m.costMicros || 0), conversions: Number(m.conversions || 0),
  };
}

function mapCampaignRow(row) {
  var c = row.campaign || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '',
    clicks: Number(m.clicks || 0), costMicros: Number(m.costMicros || 0), conversions: Number(m.conversions || 0),
  };
}

function round1(value) { return Math.round(value * 10) / 10; }
function round2(value) { return Math.round(value * 100) / 100; }

/** Lowercase, drop punctuation, collapse spaces. */
function normalize(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9À-￿\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function squash(text) { return normalize(text).replace(/ /g, ''); }

/** Levenshtein distance, early exit above 1. Returns 0, 1 or 2 (meaning 2+). */
function editDistanceCapped(a, b) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 1) return 2;
  var i = 0;
  while (i < a.length && i < b.length && a.charAt(i) === b.charAt(i)) i++;
  if (a.length === b.length) return a.substring(i + 1) === b.substring(i + 1) ? 1 : 2;
  var longer = a.length > b.length ? a : b;
  var shorter = a.length > b.length ? b : a;
  return longer.substring(i + 1) === shorter.substring(i) ? 1 : 2;
}

/**
 * Does the search term contain a brand term? Returns 'exact', 'near' or null.
 * exact: the normalized brand appears as a whole-word phrase, or squashed
 * (so "ac me" and "acme" both match "acme").
 * near: a word in the term is one edit from a single-word brand of enough length.
 */
function matchBrand(term, brands, config) {
  var nTerm = normalize(term);
  var words = nTerm.split(' ');
  var sTerm = squash(term);
  var padded = ' ' + nTerm + ' ';
  var nearHit = false;
  for (var i = 0; i < brands.length; i++) {
    var b = normalize(brands[i]);
    if (!b) continue;
    if (padded.indexOf(' ' + b + ' ') !== -1) return 'exact';
    var sb = b.replace(/ /g, '');
    if (sb.length >= config.minFuzzyLength && sTerm.indexOf(sb) !== -1) return 'exact';
    if (config.fuzzyMatching && b.indexOf(' ') === -1 && b.length >= config.minFuzzyLength) {
      for (var j = 0; j < words.length; j++) {
        if (editDistanceCapped(words[j], b) === 1) nearHit = true;
      }
    }
  }
  return nearHit ? 'near' : null;
}

function isBrandCampaign(name, config) {
  var n = String(name).toLowerCase();
  return config.brandCampaignNameContains.some(function(s) { return s && n.indexOf(String(s).toLowerCase()) !== -1; });
}

function buildReport(termRows, campaignRows, window, config) {
  var brands = (config.brandTerms || []).filter(function(b) { return normalize(b); });
  var counts = {
    campaignsRead: 0, brandCampaignsSkipped: 0, belowCostFloor: 0, judged: 0,
    flagged: 0, brandTermsFound: 0, nearMatches: 0, termsRead: 0,
  };
  var heartbeatBase = 'Ran ' + window.start + '..' + window.end + '. ';
  if (!brands.length) {
    return {
      window: window, campaigns: [], summary: { needsBrandTerms: true, campaignsRead: 0, campaignsFlagged: 0 },
      heartbeat: heartbeatBase + 'No brand terms configured, so nothing was judged. Add them to CONFIG.brandTerms. Read-only: nothing was changed.',
    };
  }

  var totals = {};
  campaignRows.forEach(function(r) { totals[r.campaignId] = r; });
  var perCampaign = {};
  termRows.forEach(function(t) {
    counts.termsRead++;
    var c = perCampaign[t.campaignId] || (perCampaign[t.campaignId] = {
      campaignId: t.campaignId, campaignName: t.campaignName,
      termCost: 0, termConv: 0, brandClicks: 0, brandCost: 0, brandConv: 0, brandTerms: {}, near: 0,
    });
    c.termCost += t.costMicros; c.termConv += t.conversions;
    var hit = matchBrand(t.term, brands, config);
    if (hit) {
      c.brandClicks += t.clicks; c.brandCost += t.costMicros; c.brandConv += t.conversions;
      var key = normalize(t.term);
      var entry = c.brandTerms[key] || (c.brandTerms[key] = { term: key, cost: 0, kind: hit });
      entry.cost += t.costMicros;
      counts.brandTermsFound++;
      if (hit === 'near') { counts.nearMatches++; c.near++; }
    }
  });

  var out = [];
  Object.keys(totals).sort().forEach(function(id) {
    var tot = totals[id];
    counts.campaignsRead++;
    if (isBrandCampaign(tot.campaignName, config)) { counts.brandCampaignsSkipped++; return; }
    if (tot.costMicros / 1e6 < config.minCampaignCost) { counts.belowCostFloor++; return; }
    counts.judged++;
    var c = perCampaign[id];
    if (!c || c.brandCost <= 0) return;
    var share = 100 * c.brandCost / c.termCost;
    if (share < config.minBrandCostSharePct || c.brandClicks < config.minBrandClicks) return;
    counts.flagged++;
    var coverage = 100 * c.termCost / tot.costMicros;
    var reportedCpa = tot.conversions > 0 ? (tot.costMicros / 1e6) / tot.conversions : null;
    // Non-brand view: the campaign's total less the brand terms found. Hidden
    // low-volume queries stay in the non-brand side, which is why it is a lower bound on leakage.
    var nbCost = (tot.costMicros - c.brandCost) / 1e6;
    var nbConv = tot.conversions - c.brandConv;
    var nonBrandCpa = nbConv > 0 ? nbCost / nbConv : null;
    var flattering = reportedCpa !== null && nonBrandCpa !== null ? 100 * (nonBrandCpa - reportedCpa) / reportedCpa : null;
    var top = Object.keys(c.brandTerms).map(function(k) { return c.brandTerms[k]; })
      .sort(function(a, b) { return b.cost - a.cost || a.term.localeCompare(b.term); })
      .slice(0, config.maxTermsPerCampaign)
      .map(function(e) { return e.term + (e.kind === 'near' ? ' (near match)' : ''); });
    out.push({
      campaignId: id, campaignName: tot.campaignName,
      brandClicks: c.brandClicks, brandCost: round2(c.brandCost / 1e6), brandConversions: round2(c.brandConv),
      brandCostSharePct: round1(share), reportCoveragePct: round1(coverage),
      reportedCpa: reportedCpa === null ? '' : round2(reportedCpa),
      nonBrandCpa: nonBrandCpa === null ? '' : round2(nonBrandCpa),
      cpaFlatteringPct: flattering === null ? '' : round1(flattering),
      nonBrandHasNoConversions: nbConv <= 0 && tot.conversions > 0,
      nearMatchTerms: c.near,
      topBrandTerms: top,
    });
  });
  out.sort(function(a, b) { return b.brandCost - a.brandCost || a.campaignId.localeCompare(b.campaignId); });

  var brandCost = 0;
  out.forEach(function(c) { brandCost += c.brandCost; });
  var summary = {
    campaignsRead: counts.campaignsRead, brandCampaignsSkipped: counts.brandCampaignsSkipped,
    belowCostFloor: counts.belowCostFloor, campaignsJudged: counts.judged, campaignsFlagged: counts.flagged,
    nearMatchTermRows: counts.nearMatches, totalBrandCostInFlagged: round2(brandCost), searchTermRowsRead: counts.termsRead,
  };
  var heartbeat = heartbeatBase + summary.campaignsRead + ' Search campaigns read, ' + summary.brandCampaignsSkipped +
    ' brand campaigns skipped, ' + summary.belowCostFloor + ' under the cost floor, ' + summary.campaignsJudged +
    ' judged, ' + summary.campaignsFlagged + ' with brand terms above the thresholds (' + summary.totalBrandCostInFlagged +
    ' brand cost). Read-only: nothing was changed.';
  return { window: window, summary: summary, heartbeat: heartbeat, campaigns: out };
}

function formatReportLines(report, maxRows) {
  var lines = ['Brand-term leakage queue (read-only)', report.heartbeat, ''];
  if (report.summary.needsBrandTerms) return lines;
  if (!report.summary.campaignsJudged) {
    lines.push('No non-brand Search campaign cleared the cost floor. Lower minCampaignCost or raise windowDays.');
    return lines;
  }
  if (!report.campaigns.length) {
    lines.push('No non-brand campaign had brand terms above the thresholds this run.');
  }
  report.campaigns.slice(0, maxRows).forEach(function(c) {
    var cpa = c.reportedCpa === '' ? 'no conversions in the campaign' :
      'reported CPA ' + c.reportedCpa + (c.nonBrandCpa === '' ? ', no conversions left once brand is removed' :
        ', CPA without the brand terms found ' + c.nonBrandCpa + ' (' + (c.cpaFlatteringPct >= 0 ? '+' : '') + c.cpaFlatteringPct + '%)');
    lines.push('[leaking] ' + c.campaignName + ' | brand terms: ' + c.brandClicks + ' clicks, cost ' + c.brandCost + ', ' +
      c.brandConversions + ' conv, ' + c.brandCostSharePct + '% of search-term cost | ' + cpa +
      ' | report covers ' + c.reportCoveragePct + '% of campaign cost | e.g. ' + c.topBrandTerms.join(', '));
  });
  if (report.campaigns.length > maxRows) {
    lines.push('Omitted ' + (report.campaigns.length - maxRows) + ' smaller campaigns.');
  }
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, computeWindow: computeWindow, mapTermRow: mapTermRow, mapCampaignRow: mapCampaignRow,
    normalize: normalize, matchBrand: matchBrand, editDistanceCapped: editDistanceCapped,
    searchTermQuery: searchTermQuery, campaignTotalsQuery: campaignTotalsQuery,
    buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
