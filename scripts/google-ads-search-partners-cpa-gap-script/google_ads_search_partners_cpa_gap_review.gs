/**
 * Google Ads Search Partners CPA gap review
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * For each enabled Search campaign that still serves on the Search Partners
 * network, compares cost per conversion on Search Partners with cost per
 * conversion on Google Search in the same campaign over the same window, and
 * lists the campaigns where the partner network is clearly dearer or clearly
 * cheaper. The list is a review queue, not an instruction: opting out of
 * Search Partners is a campaign setting you change yourself, after checking
 * that the gap holds.
 *
 * It never edits a campaign setting, bid or budget. Preview covers every
 * AdsApp call below, but email still sends and the Sheet still writes during a
 * preview if CONFIG.emailAddress or CONFIG.sheetUrl are set, so leave both
 * blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing qualified.
 */

var CONFIG = {
  windowDays: 28,                  // Length of the comparison window.
  endOffsetDays: 1,                // 1 = window ends yesterday. Raise to your conversion lag to judge on settled data.
  minSearchConversions: 30,        // Google Search in the campaign needs this many conversions to set the yardstick.
  minPartnerClicks: 100,           // Search Partners needs at least this many clicks...
  minPartnerCostSharePct: 5,       // ...and at least this share of the campaign's cost.
  weakCpaMultiple: 1.5,            // Partner CPA at or above this multiple of Google Search CPA is a costly network.
  strongCpaMultiple: 0.67,         // Partner CPA at or below this multiple is a cheap network...
  minStrongConversions: 10,        // ...provided Search Partners has at least this many conversions.
  maxRowsToLog: 100,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

var FIRST_CHECKS = 'Before acting: confirm the gap holds over a longer window and is not a lag-affected recent period, ' +
  'and remember that Search Partners can add conversions Google Search would not, so weigh the extra cost against the conversions you would lose. ' +
  'Opting out is a campaign setting (Settings > Networks) that you change yourself; this report changes nothing.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var rows = runSearch(networkQuery(window)).map(mapRow);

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

function networkQuery(window) {
  return [
    'SELECT campaign.id, campaign.name, campaign.network_settings.target_search_network,',
    'segments.ad_network_type,',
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
  var subject = 'Search Partners CPA gaps: ' + report.campaigns.length + ' to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'tier', 'campaign', 'partnerClicks', 'partnerCost', 'partnerConversions', 'partnerCpa',
    'searchCpa', 'cpaMultiple', 'partnerCostSharePct', 'excessCost',
  ];
  var body = report.campaigns.map(function(c) {
    return [
      c.tier, c.campaignName, c.partnerClicks, c.partnerCost, c.partnerConversions, c.partnerCpa,
      c.searchCpa, c.cpaMultiple, c.partnerCostSharePct, c.excessCost,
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

function mapRow(row) {
  var c = row.campaign || {};
  var ns = c.networkSettings || {};
  var s = row.segments || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '',
    searchNetworkOn: ns.targetSearchNetwork === undefined ? null : Boolean(ns.targetSearchNetwork),
    network: s.adNetworkType === undefined ? 'UNKNOWN' : String(s.adNetworkType),
    clicks: Number(m.clicks || 0),
    costMicros: Number(m.costMicros || 0),
    conversions: Number(m.conversions || 0),
  };
}

function round1(value) { return Math.round(value * 10) / 10; }
function round2(value) { return Math.round(value * 100) / 100; }

/** Sum rows into one object per campaign with a bucket per ad network type. */
function aggregate(rows) {
  var byCampaign = {};
  rows.forEach(function(r) {
    var c = byCampaign[r.campaignId];
    if (!c) {
      c = byCampaign[r.campaignId] = {
        campaignId: r.campaignId, campaignName: r.campaignName, searchNetworkOn: r.searchNetworkOn,
        clicks: 0, costMicros: 0, conversions: 0, networks: {},
      };
    }
    var n = c.networks[r.network] || (c.networks[r.network] = { clicks: 0, costMicros: 0, conversions: 0 });
    n.clicks += r.clicks; n.costMicros += r.costMicros; n.conversions += r.conversions;
    c.clicks += r.clicks; c.costMicros += r.costMicros; c.conversions += r.conversions;
  });
  return byCampaign;
}

var EMPTY = { clicks: 0, costMicros: 0, conversions: 0 };

function buildReport(rows, window, config) {
  var counts = {
    campaignsRead: 0, alreadyOptedOut: 0, noPartnerTraffic: 0, tooFewSearchConversions: 0,
    judged: 0, costly: 0, cheap: 0, unsplitCampaigns: 0,
  };
  var out = [];
  var byCampaign = aggregate(rows);
  Object.keys(byCampaign).sort().forEach(function(id) {
    var c = byCampaign[id];
    counts.campaignsRead++;
    if (c.networks.MIXED && c.networks.MIXED.costMicros > 0) counts.unsplitCampaigns++;
    if (c.searchNetworkOn === false) { counts.alreadyOptedOut++; return; }
    var partners = c.networks.SEARCH_PARTNERS || EMPTY;
    if (partners.costMicros <= 0) { counts.noPartnerTraffic++; return; }
    var search = c.networks.SEARCH || EMPTY;
    if (search.conversions < config.minSearchConversions || search.costMicros <= 0) {
      counts.tooFewSearchConversions++;
      return;
    }
    counts.judged++;
    var searchCpa = (search.costMicros / 1e6) / search.conversions;
    var cost = partners.costMicros / 1e6;
    var share = 100 * partners.costMicros / c.costMicros;
    if (partners.clicks < config.minPartnerClicks || share < config.minPartnerCostSharePct) return;
    var cpa = partners.conversions > 0 ? cost / partners.conversions : null;
    var tier = null;
    if (partners.conversions === 0) {
      if (cost >= searchCpa * config.weakCpaMultiple) tier = 'costly_network';
    } else if (cpa >= searchCpa * config.weakCpaMultiple) {
      tier = 'costly_network';
    } else if (cpa <= searchCpa * config.strongCpaMultiple && partners.conversions >= config.minStrongConversions) {
      tier = 'cheap_network';
    }
    if (!tier) return;
    counts[tier === 'costly_network' ? 'costly' : 'cheap']++;
    out.push({
      tier: tier,
      campaignId: c.campaignId,
      campaignName: c.campaignName,
      partnerClicks: partners.clicks,
      partnerCost: round2(cost),
      partnerConversions: round2(partners.conversions),
      partnerCpa: cpa === null ? '' : round2(cpa),
      searchCpa: round2(searchCpa),
      cpaMultiple: cpa === null ? '' : round2(cpa / searchCpa),
      partnerCostSharePct: round1(share),
      excessCost: tier === 'costly_network' ? round2(cost - partners.conversions * searchCpa) : 0,
    });
  });

  var order = { costly_network: 0, cheap_network: 1 };
  out.sort(function(a, b) {
    return order[a.tier] - order[b.tier] ||
      (a.tier === 'costly_network' ? b.excessCost - a.excessCost : b.partnerConversions - a.partnerConversions) ||
      a.campaignId.localeCompare(b.campaignId);
  });

  var excess = 0;
  out.forEach(function(c) { excess += c.excessCost; });
  var summary = {
    campaignsRead: counts.campaignsRead,
    alreadyOptedOut: counts.alreadyOptedOut,
    noPartnerTraffic: counts.noPartnerTraffic,
    tooFewSearchConversions: counts.tooFewSearchConversions,
    campaignsJudged: counts.judged,
    unsplitCampaigns: counts.unsplitCampaigns,
    costlyCount: counts.costly,
    cheapCount: counts.cheap,
    totalExcessCost: round2(excess),
  };
  var heartbeat = 'Ran ' + window.start + '..' + window.end + '. ' + summary.campaignsRead + ' Search campaigns read, ' +
    summary.campaignsJudged + ' judged, ' + summary.alreadyOptedOut + ' already opted out of Search Partners, ' +
    summary.noPartnerTraffic + ' with no partner spend, ' + summary.tooFewSearchConversions + ' skipped for under ' +
    config.minSearchConversions + ' Google Search conversions, ' + summary.costlyCount + ' costly and ' +
    summary.cheapCount + ' cheap partner networks to review. Read-only: nothing was changed.';
  return { window: window, summary: summary, heartbeat: heartbeat, campaigns: out };
}

function formatReportLines(report, maxRows) {
  var lines = ['Search Partners CPA gap review (read-only)', report.heartbeat, ''];
  if (!report.summary.campaignsJudged) {
    lines.push('No Search campaign with partner spend had enough Google Search conversions to judge. Raise windowDays or lower minSearchConversions.');
    return lines;
  }
  if (!report.campaigns.length) {
    lines.push('No campaign cleared the thresholds this run.');
  }
  report.campaigns.slice(0, maxRows).forEach(function(c) {
    var cpa = c.partnerCpa === '' ? 'no conversions' : c.partnerCpa + ' per conversion (' + c.cpaMultiple + 'x Google Search)';
    lines.push('[' + c.tier + '] ' + c.campaignName + ' | Search Partners: ' + c.partnerClicks + ' clicks, cost ' +
      c.partnerCost + ', ' + c.partnerConversions + ' conv, ' + cpa + ', Google Search CPA ' + c.searchCpa + ', ' +
      c.partnerCostSharePct + '% of campaign cost' + (c.tier === 'costly_network' ? ', ' + c.excessCost + ' above Google Search CPA' : ''));
  });
  if (report.campaigns.length > maxRows) {
    lines.push('Omitted ' + (report.campaigns.length - maxRows) + ' lower-priority campaigns.');
  }
  if (report.summary.unsplitCampaigns) {
    lines.push('', report.summary.unsplitCampaigns + ' campaign(s) had spend reported as MIXED, which cannot be split by network; their partner share may be understated.');
  }
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, computeWindow: computeWindow, mapRow: mapRow, networkQuery: networkQuery,
    buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
