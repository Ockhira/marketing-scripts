/**
 * Google Ads Shopping product waste queue
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Reads product-level performance for enabled Shopping campaigns over a recent
 * window, sums each product across campaigns, and lists the products that
 * took real clicks and real money without converting (or converted at a cost
 * far above the account's own Shopping CPA). The list is a review queue, not a
 * verdict: a product with clicks and no sales is as often a feed, price,
 * stock or product-page problem as a bad product.
 *
 * It never edits a listing group, bid, label or feed. Preview covers every
 * AdsApp call below, but email still sends and the Sheet still writes during a
 * preview if CONFIG.emailAddress or CONFIG.sheetUrl are set, so leave both
 * blank while previewing.
 *
 * Scope: standard Shopping campaigns only. Performance Max is not read.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing qualified, so a silent schedule means something broke.
 */

var CONFIG = {
  windowDays: 30,                  // Length of the product performance window.
  endOffsetDays: 1,                // 1 = window ends yesterday. Raise to your conversion lag to judge on settled data.
  minClicks: 100,                  // A zero-conversion product needs at least this many clicks in the window.
  minCostCpaMultiple: 1.5,         // ...and must have cost at least this multiple of the reference CPA.
  expensiveCpaMultiple: 2.5,       // A converting product is flagged when its cost per conversion exceeds this multiple.
  referenceCpa: 0,                 // Account currency. 0 = use the account's own Shopping cost / conversions over the same window.
  minVisibleCostSharePct: 90,      // Below this share of Shopping cost visible in the product report, the report says so.
  maxRowsToLog: 100,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

var FIRST_CHECKS = 'Before excluding: price and availability against the product page, title and image, ' +
  'whether the page loads and converts for other traffic, and how long it has been live.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var productRows = fetchProductRows(window).map(mapProductRow);
  var campaignRows = fetchCampaignRows(window).map(mapCampaignRow);

  var report = buildReport(productRows, campaignRows, window, CONFIG);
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

function fetchProductRows(window) {
  var query = [
    'SELECT',
    '  campaign.id, campaign.name, segments.product_item_id, segments.product_title,',
    '  metrics.impressions, metrics.clicks, metrics.cost_micros,',
    '  metrics.conversions, metrics.conversions_value',
    'FROM shopping_performance_view',
    "WHERE campaign.advertising_channel_type = 'SHOPPING'",
    "AND campaign.status = 'ENABLED'",
    'AND metrics.clicks > 0',
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
  return runSearch(query);
}

function fetchCampaignRows(window) {
  var query = [
    'SELECT campaign.id, metrics.cost_micros, metrics.conversions',
    'FROM campaign',
    "WHERE campaign.advertising_channel_type = 'SHOPPING'",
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
  var subject = 'Shopping product waste queue: ' + (report.summary.wasteCount + report.summary.expensiveCount) +
    ' to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'tier', 'itemId', 'title', 'clicks', 'impressions', 'cost', 'conversions',
    'costPerConversion', 'cpaVsReference', 'shareOfShoppingCostPct', 'campaigns',
  ];
  var body = report.products.map(function(p) {
    return [
      p.tier, p.itemId, p.title, p.clicks, p.impressions, p.cost, p.conversions,
      p.costPerConversion, p.cpaVsReference, p.shareOfShoppingCostPct, p.campaigns,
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

function mapProductRow(row) {
  var c = row.campaign || {};
  var s = row.segments || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaignName: c.name,
    itemId: s.productItemId, title: s.productTitle || '',
    impressions: Number(m.impressions || 0),
    clicks: Number(m.clicks || 0),
    costMicros: Number(m.costMicros || 0),
    conversions: Number(m.conversions || 0),
    conversionsValue: Number(m.conversionsValue || 0),
  };
}

function mapCampaignRow(row) {
  var m = row.metrics || {};
  return { costMicros: Number(m.costMicros || 0), conversions: Number(m.conversions || 0) };
}

function normalizeItemId(id) { return String(id || '').trim(); }

function round1(value) { return Math.round(value * 10) / 10; }
function round2(value) { return Math.round(value * 100) / 100; }

/** One record per item ID, summed across campaigns. The title comes from the costliest row. */
function aggregateProducts(rows) {
  var byItem = {};
  rows.forEach(function(r) {
    var key = normalizeItemId(r.itemId);
    if (!key) return;
    var p = byItem[key];
    if (!p) {
      p = byItem[key] = {
        itemId: key, title: '', titleCost: -1, impressions: 0, clicks: 0, costMicros: 0,
        conversions: 0, conversionsValue: 0, campaigns: {},
      };
    }
    p.impressions += r.impressions;
    p.clicks += r.clicks;
    p.costMicros += r.costMicros;
    p.conversions += r.conversions;
    p.conversionsValue += r.conversionsValue;
    p.campaigns[r.campaignId] = true;
    if (r.costMicros > p.titleCost) { p.titleCost = r.costMicros; p.title = r.title; }
  });
  return byItem;
}

function buildReport(productRows, campaignRows, window, config) {
  var products = aggregateProducts(productRows);

  var campaignCost = 0, campaignConv = 0;
  campaignRows.forEach(function(c) { campaignCost += c.costMicros; campaignConv += c.conversions; });
  var productCost = 0;
  productRows.forEach(function(r) { productCost += r.costMicros; });

  var accountCpa = campaignConv > 0 ? campaignCost / 1e6 / campaignConv : 0;
  var referenceCpa = config.referenceCpa > 0 ? config.referenceCpa : accountCpa;
  var referenceSource = config.referenceCpa > 0 ? 'configured' : 'account';
  var visibleSharePct = campaignCost > 0 ? round1(100 * productCost / campaignCost) : 0;
  var noReference = !(referenceCpa > 0);

  var out = [];
  var counts = { waste_review: 0, expensive_converter: 0, below_threshold: 0, healthy: 0 };
  var flaggedCostMicros = 0;

  Object.keys(products).sort().forEach(function(key) {
    var p = products[key];
    if (noReference) { counts.below_threshold++; return; }
    var cost = p.costMicros / 1e6;
    var tier = null;
    if (p.conversions === 0) {
      if (p.clicks >= config.minClicks && cost >= referenceCpa * config.minCostCpaMultiple) tier = 'waste_review';
    } else if (p.clicks >= config.minClicks && cost / p.conversions > referenceCpa * config.expensiveCpaMultiple) {
      tier = 'expensive_converter';
    }
    if (!tier) {
      if (p.conversions === 0) counts.below_threshold++; else counts.healthy++;
      return;
    }
    counts[tier]++;
    flaggedCostMicros += p.costMicros;
    var cpc = p.conversions > 0 ? cost / p.conversions : null;
    out.push({
      tier: tier,
      itemId: p.itemId,
      title: p.title,
      clicks: p.clicks,
      impressions: p.impressions,
      cost: round2(cost),
      conversions: round2(p.conversions),
      costPerConversion: cpc === null ? '' : round2(cpc),
      cpaVsReference: cpc === null ? '' : round2(cpc / referenceCpa),
      shareOfShoppingCostPct: campaignCost > 0 ? round1(100 * p.costMicros / campaignCost) : 0,
      campaigns: Object.keys(p.campaigns).length,
    });
  });

  var order = { waste_review: 0, expensive_converter: 1 };
  out.sort(function(a, b) {
    return order[a.tier] - order[b.tier] || b.cost - a.cost || a.itemId.localeCompare(b.itemId);
  });

  var summary = {
    productsRead: Object.keys(products).length,
    wasteCount: counts.waste_review,
    expensiveCount: counts.expensive_converter,
    belowThresholdCount: counts.below_threshold,
    healthyCount: counts.healthy,
    flaggedCostSharePct: campaignCost > 0 ? round1(100 * flaggedCostMicros / campaignCost) : 0,
    referenceCpa: round2(referenceCpa),
    referenceSource: referenceSource,
    visibleCostSharePct: visibleSharePct,
    lowVisibility: campaignCost > 0 && visibleSharePct < config.minVisibleCostSharePct,
    trackingCheckFirst: noReference && campaignCost > 0,
  };

  var heartbeat = 'Ran ' + window.start + '..' + window.end + '. ' + summary.productsRead +
    ' products read, ' + (summary.wasteCount + summary.expensiveCount) + ' to review (' +
    summary.flaggedCostSharePct + '% of Shopping cost), reference CPA ' + summary.referenceCpa +
    ' (' + referenceSource + '), ' + visibleSharePct + '% of Shopping cost visible in the product report. ' +
    'Read-only: nothing was changed.';

  return { window: window, summary: summary, heartbeat: heartbeat, products: out };
}

function formatReportLines(report, maxRows) {
  var lines = ['Shopping product waste queue (read-only)', report.heartbeat, ''];
  if (report.summary.trackingCheckFirst) {
    lines.push('NO PRODUCTS FLAGGED: Shopping campaigns spent money but recorded no conversions, so there is no reference ' +
      'CPA to judge products against. Check conversion tracking first, or set CONFIG.referenceCpa.', '');
    return lines;
  }
  if (report.summary.lowVisibility) {
    lines.push('WARNING: only ' + report.summary.visibleCostSharePct + '% of Shopping cost appears in the product report, ' +
      'so some spend cannot be attributed to a product.', '');
  }
  if (!report.summary.productsRead) {
    lines.push('No product rows returned for enabled Shopping campaigns in this window.');
    return lines;
  }
  if (!report.products.length) {
    lines.push('No product cleared the thresholds this run.');
    return lines;
  }
  report.products.slice(0, maxRows).forEach(function(p) {
    var extra = p.tier === 'expensive_converter'
      ? ', ' + p.costPerConversion + ' per conversion (' + p.cpaVsReference + 'x reference)' : '';
    lines.push('[' + p.tier + '] ' + p.itemId + ' "' + p.title + '": ' + p.clicks + ' clicks, cost ' + p.cost +
      ', ' + p.conversions + ' conv' + extra + ', ' + p.shareOfShoppingCostPct + '% of Shopping cost');
  });
  if (report.products.length > maxRows) {
    lines.push('Omitted ' + (report.products.length - maxRows) + ' lower-priority products.');
  }
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, computeWindow: computeWindow, mapProductRow: mapProductRow,
    mapCampaignRow: mapCampaignRow, normalizeItemId: normalizeItemId,
    buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
