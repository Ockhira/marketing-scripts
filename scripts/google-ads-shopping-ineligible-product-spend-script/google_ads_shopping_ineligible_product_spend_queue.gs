/**
 * Google Ads Shopping ineligible-product spend queue
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Joins two things Google Ads already holds: what each Shopping product spent
 * recently (shopping_performance_view) and whether the product can show in ads
 * right now (shopping_product.status, from the linked Merchant Center
 * account). It lists products that are still taking spend although they are
 * NOT_ELIGIBLE or have left the feed, products that spent in the window and
 * are NOT_ELIGIBLE now, and ELIGIBLE_LIMITED products that carry real spend.
 *
 * The status is a snapshot of today, the spend is history. A product that went
 * ineligible mid-window will show window spend that was legitimate when it
 * happened, which is why spend in the last few days is a separate, higher tier.
 * Google notes that status can take up to 24 hours to update, so a single
 * recent day of spend is a prompt to check, not a verdict.
 *
 * It never edits a listing group, bid, label or feed. Preview covers every
 * AdsApp call below, but email still sends and the Sheet still writes during a
 * preview if CONFIG.emailAddress or CONFIG.sheetUrl are set, so leave both
 * blank while previewing.
 *
 * Scope: standard Shopping campaigns. Performance Max is not read.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing qualified, so a silent schedule means something broke.
 */

var CONFIG = {
  windowDays: 28,                  // Spend window for the "spent in the window" tiers.
  recentDays: 3,                   // Spend inside the last N days counts as "still spending".
  endOffsetDays: 0,                // 0 = windows end today. Status is a snapshot of now, so recent days matter.
  minCost: 10,                     // Ignore products below this cost in the window (account currency).
  minMatchedSharePct: 50,          // Below this share of spend matched to a product record, the report refuses the missing-from-feed tier.
  maxRowsToLog: 100,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

var FIRST_CHECKS = 'Before acting: confirm the status in Merchant Center diagnostics, check the product page and stock, ' +
  'and check whether the feed refresh has run since the product changed. Status can lag by up to 24 hours.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var windows = computeWindows(todayYmd, CONFIG);

  var windowRows = fetchSpendRows(windows.window).map(mapSpendRow);
  var recentRows = fetchSpendRows(windows.recent).map(mapSpendRow);
  var productRows = fetchProductStatusRows().map(mapProductStatusRow);

  var report = buildReport(windowRows, recentRows, productRows, windows, CONFIG);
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

function fetchSpendRows(range) {
  var query = [
    'SELECT',
    '  segments.product_item_id, segments.product_title,',
    '  metrics.clicks, metrics.cost_micros, metrics.conversions',
    'FROM shopping_performance_view',
    "WHERE campaign.advertising_channel_type = 'SHOPPING'",
    "AND campaign.status = 'ENABLED'",
    'AND metrics.cost_micros > 0',
    "AND segments.date BETWEEN '" + range.start + "' AND '" + range.end + "'",
  ].join(' ');
  return runSearch(query);
}

// Account scope: no campaign or ad group filter, so every product in the linked
// Merchant Center accounts comes back.
function fetchProductStatusRows() {
  var query = [
    'SELECT shopping_product.item_id, shopping_product.title, shopping_product.status',
    'FROM shopping_product',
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
  var s = report.summary;
  var subject = 'Shopping ineligible-product spend: ' + (s.stillSpendingCount + s.windowSpendCount + s.limitedCount + s.missingCount) +
    ' to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'tier', 'itemId', 'title', 'status', 'windowCost', 'recentCost', 'windowClicks',
    'windowConversions', 'shareOfShoppingCostPct',
  ];
  var body = report.products.map(function(p) {
    return [
      p.tier, p.itemId, p.title, p.status, p.windowCost, p.recentCost, p.windowClicks,
      p.windowConversions, p.shareOfShoppingCostPct,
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

function computeWindows(todayYmd, config) {
  var end = addDaysYmd(todayYmd, -config.endOffsetDays);
  return {
    window: { start: addDaysYmd(end, -(config.windowDays - 1)), end: end },
    recent: { start: addDaysYmd(end, -(config.recentDays - 1)), end: end },
  };
}

function mapSpendRow(row) {
  var s = row.segments || {};
  var m = row.metrics || {};
  return {
    itemId: s.productItemId, title: s.productTitle || '',
    clicks: Number(m.clicks || 0),
    costMicros: Number(m.costMicros || 0),
    conversions: Number(m.conversions || 0),
  };
}

function mapProductStatusRow(row) {
  var p = row.shoppingProduct || {};
  return { itemId: p.itemId, title: p.title || '', status: String(p.status || 'UNKNOWN') };
}

/** Item IDs are compared trimmed and lower-cased: performance rows and product records can differ in case. */
function normalizeItemId(id) { return String(id || '').trim().toLowerCase(); }

function round1(value) { return Math.round(value * 10) / 10; }
function round2(value) { return Math.round(value * 100) / 100; }

function aggregateSpend(rows) {
  var byItem = {};
  rows.forEach(function(r) {
    var key = normalizeItemId(r.itemId);
    if (!key) return;
    var p = byItem[key];
    if (!p) p = byItem[key] = { itemId: key, title: '', titleCost: -1, clicks: 0, costMicros: 0, conversions: 0 };
    p.clicks += r.clicks;
    p.costMicros += r.costMicros;
    p.conversions += r.conversions;
    if (r.costMicros > p.titleCost) { p.titleCost = r.costMicros; p.title = r.title; }
  });
  return byItem;
}

function statusByItem(productRows) {
  var byItem = {};
  productRows.forEach(function(r) {
    var key = normalizeItemId(r.itemId);
    if (key) byItem[key] = r;
  });
  return byItem;
}

function buildReport(windowRows, recentRows, productRows, windows, config) {
  var spend = aggregateSpend(windowRows);
  var recent = aggregateSpend(recentRows);
  var status = statusByItem(productRows);

  var totalCost = 0;
  Object.keys(spend).forEach(function(k) { totalCost += spend[k].costMicros; });
  var matchedCost = 0;
  Object.keys(spend).forEach(function(k) { if (status[k]) matchedCost += spend[k].costMicros; });
  var matchedSharePct = totalCost > 0 ? round1(100 * matchedCost / totalCost) : 0;

  var noStatusRows = productRows.length === 0;
  var lowMatch = !noStatusRows && totalCost > 0 && matchedSharePct < config.minMatchedSharePct;
  var counts = { still_spending: 0, window_spend: 0, limited_with_spend: 0, missing_from_feed: 0, not_flagged: 0, below_floor: 0 };
  var flaggedCostMicros = 0;
  var out = [];

  if (!noStatusRows) {
    Object.keys(spend).sort().forEach(function(key) {
      var p = spend[key];
      var cost = p.costMicros / 1e6;
      if (cost < config.minCost) { counts.below_floor++; return; }
      var rec = recent[key];
      var recentCost = rec ? rec.costMicros / 1e6 : 0;
      var st = status[key];
      var tier = null;
      if (!st) {
        if (!lowMatch && recentCost > 0) tier = 'missing_from_feed';
      } else if (st.status === 'NOT_ELIGIBLE') {
        tier = recentCost > 0 ? 'still_spending' : 'window_spend';
      } else if (st.status === 'ELIGIBLE_LIMITED') {
        tier = 'limited_with_spend';
      }
      if (!tier) { counts.not_flagged++; return; }
      counts[tier]++;
      flaggedCostMicros += p.costMicros;
      out.push({
        tier: tier,
        itemId: p.itemId,
        title: p.title || (st ? st.title : ''),
        status: st ? st.status : 'NOT_IN_MERCHANT_CENTER',
        windowCost: round2(cost),
        recentCost: round2(recentCost),
        windowClicks: p.clicks,
        windowConversions: round2(p.conversions),
        shareOfShoppingCostPct: totalCost > 0 ? round1(100 * p.costMicros / totalCost) : 0,
      });
    });
  }

  var order = { still_spending: 0, missing_from_feed: 1, window_spend: 2, limited_with_spend: 3 };
  out.sort(function(a, b) {
    return order[a.tier] - order[b.tier] || b.windowCost - a.windowCost || a.itemId.localeCompare(b.itemId);
  });

  var summary = {
    productsWithSpend: Object.keys(spend).length,
    productRecordsRead: productRows.length,
    stillSpendingCount: counts.still_spending,
    windowSpendCount: counts.window_spend,
    limitedCount: counts.limited_with_spend,
    missingCount: counts.missing_from_feed,
    notFlaggedCount: counts.not_flagged,
    belowFloorCount: counts.below_floor,
    flaggedCostSharePct: totalCost > 0 ? round1(100 * flaggedCostMicros / totalCost) : 0,
    matchedSharePct: matchedSharePct,
    lowMatch: lowMatch,
    noStatusRows: noStatusRows,
  };

  var heartbeat = 'Ran ' + windows.window.start + '..' + windows.window.end + ' (recent ' + windows.recent.start + '..' +
    windows.recent.end + '). ' + summary.productsWithSpend + ' products with spend, ' + summary.productRecordsRead +
    ' product records read, ' + out.length + ' to review (' + summary.flaggedCostSharePct + '% of product-reported Shopping cost), ' +
    matchedSharePct + '% of spend matched to a product record. Read-only: nothing was changed.';

  return { windows: windows, summary: summary, heartbeat: heartbeat, products: out };
}

function formatReportLines(report, maxRows) {
  var lines = ['Shopping ineligible-product spend queue (read-only)', report.heartbeat, ''];
  if (report.summary.noStatusRows) {
    lines.push('NO PRODUCTS JUDGED: shopping_product returned no records, so there is no status to join to spend. ' +
      'Check that a Merchant Center account is linked to this Google Ads account and has products.', '');
    return lines;
  }
  if (report.summary.lowMatch) {
    lines.push('WARNING: only ' + report.summary.matchedSharePct + '% of spend matched a product record, so item ID formats ' +
      'may differ between the two reports. The missing-from-feed tier is suppressed this run.', '');
  }
  if (!report.summary.productsWithSpend) {
    lines.push('No product spend returned for enabled Shopping campaigns in this window.');
    return lines;
  }
  if (!report.products.length) {
    lines.push('No product cleared the rules this run.');
    return lines;
  }
  report.products.slice(0, maxRows).forEach(function(p) {
    lines.push('[' + p.tier + '] ' + p.itemId + ' "' + p.title + '" (' + p.status + '): window cost ' + p.windowCost +
      ', recent cost ' + p.recentCost + ', ' + p.windowClicks + ' clicks, ' + p.windowConversions + ' conv, ' +
      p.shareOfShoppingCostPct + '% of product-reported Shopping cost');
  });
  if (report.products.length > maxRows) {
    lines.push('Omitted ' + (report.products.length - maxRows) + ' lower-priority products.');
  }
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, computeWindows: computeWindows, mapSpendRow: mapSpendRow,
    mapProductStatusRow: mapProductStatusRow, normalizeItemId: normalizeItemId,
    buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
