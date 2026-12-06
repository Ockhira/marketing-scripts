/**
 * Google Ads Shopping zero-traffic product queue
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Lists the eligible products in the linked Merchant Center catalogue that
 * Shopping and Performance Max are not showing. It joins three things Google
 * Ads already holds:
 *   1. every product in the linked Merchant Center accounts, with its status
 *      (shopping_product at account scope);
 *   2. which products an enabled Shopping or Performance Max campaign includes
 *      (shopping_product filtered to enabled campaigns);
 *   3. impressions and clicks per product over a short and a long window
 *      (shopping_performance_view).
 *
 * Reporting views leave out rows with zero impressions, so "no row" is read as
 * zero traffic. That only holds when the product IDs in the two sources line
 * up, which is why the script measures how much of the impression volume it
 * could match to a product record and refuses the zero-impression tiers when
 * too little matched.
 *
 * Tiers, for products whose status is ELIGIBLE or ELIGIBLE_LIMITED:
 *   not_targeted      no enabled campaign includes it, and no impressions in the short window
 *   never_served      included, but no impressions in the long window
 *   gone_dark         no impressions in the short window, impressions earlier in the long window
 *   seen_not_clicked  impressions above a floor in the short window, zero clicks
 *
 * NOT_ELIGIBLE products are counted and skipped: that is a feed or policy
 * problem, not a traffic one. Shopping has no product creation date, so a
 * never_served product may simply be new; check the date it entered the feed.
 *
 * It never edits a listing group, product set, label, bid or feed. The Sheet
 * output includes a proposed custom-label value per product for you to copy
 * into a supplemental feed after review. Do not connect the output Sheet
 * itself as a supplemental feed: that would turn a report into an unattended
 * change to what your campaigns show.
 *
 * Preview covers every AdsApp call below, but email still sends and the Sheet
 * still writes during a preview if CONFIG.emailAddress or CONFIG.sheetUrl are
 * set, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing qualified, so a silent schedule means something broke.
 */

var CONFIG = {
  shortDays: 30,                   // "Recently" window. No impressions here is what puts a product on the list.
  longDays: 90,                    // Longer window that separates never_served from gone_dark.
  endOffsetDays: 1,                // 1 = windows end yesterday, so a part day does not count as zero.
  channelTypes: ['SHOPPING', 'PERFORMANCE_MAX'],
  minImpressionsNoClick: 200,      // seen_not_clicked needs at least this many short-window impressions.
  minMatchedSharePct: 50,          // Below this share of impressions matched to a product record, zero-impression tiers are refused.
  checkTargeting: true,            // Query which products enabled campaigns include. If the query fails, targeting is reported as unknown.
  minGroupProducts: 5,             // A brand or product type needs this many eligible products to appear in the group summary.
  maxGroupsToShow: 10,
  labelPrefix: 'zt_',              // Proposed custom-label value is labelPrefix + tier. Copy it by hand after review.
  maxRowsToLog: 100,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

var JUDGED_STATUSES = { ELIGIBLE: true, ELIGIBLE_LIMITED: true };
var TIER_ORDER = { not_targeted: 0, never_served: 1, gone_dark: 2, seen_not_clicked: 3 };

var FIRST_CHECKS = 'Before acting: check when each product entered the feed (new products have had little time), ' +
  'confirm the listing groups or product sets of the campaign meant to show it, and look at the title and price ' +
  'against what a shopper would search for. Product status can lag by up to 24 hours.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var windows = computeWindows(todayYmd, CONFIG);

  var products = fetchProducts();
  var targeting = CONFIG.checkTargeting ? fetchTargeting(CONFIG.channelTypes) : { rows: null, note: 'targeting check off' };
  var shortRows = fetchTrafficRows(windows.short, CONFIG.channelTypes).map(mapTrafficRow);
  var longRows = fetchTrafficRows(windows.long, CONFIG.channelTypes).map(mapTrafficRow);

  var report = buildReport({
    products: products.rows.map(mapProductRow),
    productNote: products.note,
    targetedIds: targeting.rows ? targeting.rows.map(mapTargetingRow) : null,
    targetingNote: targeting.note,
    shortRows: shortRows,
    longRows: longRows,
  }, windows, CONFIG);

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

function channelClause(channelTypes) {
  return 'campaign.advertising_channel_type IN (' + channelTypes.map(function(c) { return "'" + c + "'"; }).join(', ') + ')';
}

// Account scope: no campaign filter, so every product in the linked Merchant
// Center accounts comes back. Brand and product type are nice to have; if the
// runtime rejects them, retry with the core fields and say so in the heartbeat.
function fetchProducts() {
  var full = 'SELECT shopping_product.item_id, shopping_product.title, shopping_product.status, ' +
    'shopping_product.brand, shopping_product.product_type_level1 FROM shopping_product';
  var core = 'SELECT shopping_product.item_id, shopping_product.title, shopping_product.status FROM shopping_product';
  try {
    return { rows: runSearch(full), note: '' };
  } catch (e) {
    Logger.log('Product query with brand and product type failed (' + e + '); retrying with core fields.');
    return { rows: runSearch(core), note: 'brand and product type unavailable' };
  }
}

// Filtering shopping_product to campaigns returns the products those campaigns
// include. If the runtime rejects the query, targeting becomes unknown and the
// not_targeted tier is not used.
function fetchTargeting(channelTypes) {
  var query = 'SELECT shopping_product.item_id, campaign.id FROM shopping_product ' +
    "WHERE campaign.status = 'ENABLED' AND " + channelClause(channelTypes);
  try {
    return { rows: runSearch(query), note: '' };
  } catch (e) {
    Logger.log('Targeting query failed (' + e + '); not_targeted tier disabled this run.');
    return { rows: null, note: 'targeting query failed' };
  }
}

// Any campaign status: a paused campaign's past impressions still count as the
// product having been shown.
function fetchTrafficRows(range, channelTypes) {
  var query = [
    'SELECT segments.product_item_id, metrics.impressions, metrics.clicks, metrics.cost_micros',
    'FROM shopping_performance_view',
    'WHERE ' + channelClause(channelTypes),
    'AND metrics.impressions > 0',
    "AND segments.date BETWEEN '" + range.start + "' AND '" + range.end + "'",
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
  var subject = 'Shopping zero-traffic products: ' + report.products.length + ' to review, ' +
    report.summary.zeroShortSharePct + '% of eligible catalogue unseen (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'tier', 'itemId', 'title', 'status', 'brand', 'productType', 'targeted',
    'shortImpressions', 'shortClicks', 'longImpressions', 'longClicks', 'proposedLabel',
  ];
  var body = report.products.map(function(p) {
    return [
      p.tier, p.itemId, p.title, p.status, p.brand, p.productType, p.targeted,
      p.shortImpressions, p.shortClicks, p.longImpressions, p.longClicks, p.proposedLabel,
    ];
  });
  var pad = function(row) { while (row.length < headers.length) row.push(''); return row; };
  var values = [pad(['Heartbeat', report.heartbeat]), pad(['Proposed labels are for review; copy approved rows into a supplemental feed by hand.'])]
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
    short: { start: addDaysYmd(end, -(config.shortDays - 1)), end: end },
    long: { start: addDaysYmd(end, -(config.longDays - 1)), end: end },
  };
}

function mapProductRow(row) {
  var p = row.shoppingProduct || {};
  return {
    itemId: p.itemId, title: p.title || '', status: String(p.status || 'UNKNOWN'),
    brand: p.brand || '', productType: p.productTypeLevel1 || '',
  };
}

function mapTargetingRow(row) {
  return (row.shoppingProduct || {}).itemId;
}

function mapTrafficRow(row) {
  var s = row.segments || {};
  var m = row.metrics || {};
  return {
    itemId: s.productItemId,
    impressions: Number(m.impressions || 0),
    clicks: Number(m.clicks || 0),
    costMicros: Number(m.costMicros || 0),
  };
}

/** Item IDs are compared trimmed and lower-cased: performance rows and product records can differ in case. */
function normalizeItemId(id) { return String(id || '').trim().toLowerCase(); }

function round1(value) { return Math.round(value * 10) / 10; }
function pct(part, whole) { return whole > 0 ? round1(100 * part / whole) : 0; }

/** Sums traffic per item across campaigns and rows. */
function aggregateTraffic(rows) {
  var byItem = {};
  var total = 0;
  rows.forEach(function(r) {
    var key = normalizeItemId(r.itemId);
    if (!key) return;
    var t = byItem[key] || (byItem[key] = { impressions: 0, clicks: 0 });
    t.impressions += r.impressions;
    t.clicks += r.clicks;
    total += r.impressions;
  });
  return { byItem: byItem, totalImpressions: total };
}

function classify(product, shortT, longT, targetedSet, zeroTiersAllowed, config) {
  var shortImpr = shortT ? shortT.impressions : 0;
  var longImpr = longT ? longT.impressions : 0;
  if (shortImpr === 0) {
    if (!zeroTiersAllowed) return null;
    if (targetedSet && !targetedSet[product.key]) return 'not_targeted';
    return longImpr === 0 ? 'never_served' : 'gone_dark';
  }
  if (shortImpr >= config.minImpressionsNoClick && shortT.clicks === 0) return 'seen_not_clicked';
  return null;
}

function summariseGroups(rows, field, config) {
  var groups = {};
  rows.forEach(function(r) {
    var name = r[field];
    if (!name) return;
    var g = groups[name] || (groups[name] = { name: name, eligible: 0, zeroTraffic: 0 });
    g.eligible++;
    if (r.zeroShort) g.zeroTraffic++;
  });
  return Object.keys(groups).map(function(k) { return groups[k]; })
    .filter(function(g) { return g.eligible >= config.minGroupProducts && g.zeroTraffic > 0; })
    .map(function(g) { return { name: g.name, eligible: g.eligible, zeroTraffic: g.zeroTraffic, zeroTrafficPct: pct(g.zeroTraffic, g.eligible) }; })
    .sort(function(a, b) { return b.zeroTrafficPct - a.zeroTrafficPct || b.zeroTraffic - a.zeroTraffic || a.name.localeCompare(b.name); })
    .slice(0, config.maxGroupsToShow);
}

/**
 * input: { products, productNote, targetedIds (array or null), targetingNote, shortRows, longRows }
 */
function buildReport(input, windows, config) {
  var shortAgg = aggregateTraffic(input.shortRows);
  var longAgg = aggregateTraffic(input.longRows);

  var catalogue = {};
  input.products.forEach(function(p) {
    var key = normalizeItemId(p.itemId);
    if (key) catalogue[key] = { key: key, itemId: key, title: p.title, status: p.status, brand: p.brand, productType: p.productType };
  });
  var keys = Object.keys(catalogue).sort();

  var targetedSet = null;
  if (input.targetedIds) {
    targetedSet = {};
    input.targetedIds.forEach(function(id) { var k = normalizeItemId(id); if (k) targetedSet[k] = true; });
  }

  var matchedImpr = 0;
  Object.keys(shortAgg.byItem).forEach(function(k) { if (catalogue[k]) matchedImpr += shortAgg.byItem[k].impressions; });
  var matchedSharePct = pct(matchedImpr, shortAgg.totalImpressions);

  var noProducts = keys.length === 0;
  var accountDark = !noProducts && shortAgg.totalImpressions === 0;
  var lowMatch = !noProducts && !accountDark && matchedSharePct < config.minMatchedSharePct;
  var zeroTiersAllowed = !noProducts && !accountDark && !lowMatch;

  var counts = { not_targeted: 0, never_served: 0, gone_dark: 0, seen_not_clicked: 0 };
  var statusCounts = {};
  var eligibleRows = [];
  var out = [];

  if (!noProducts && !accountDark) {
    keys.forEach(function(key) {
      var p = catalogue[key];
      statusCounts[p.status] = (statusCounts[p.status] || 0) + 1;
      if (!JUDGED_STATUSES[p.status]) return;
      var s = shortAgg.byItem[key];
      var l = longAgg.byItem[key];
      eligibleRows.push({ brand: p.brand, productType: p.productType, zeroShort: !s || s.impressions === 0 });
      var tier = classify(p, s, l, targetedSet, zeroTiersAllowed, config);
      if (!tier) return;
      counts[tier]++;
      out.push({
        tier: tier,
        itemId: p.itemId,
        title: p.title,
        status: p.status,
        brand: p.brand,
        productType: p.productType,
        targeted: targetedSet ? (targetedSet[key] ? 'yes' : 'no') : 'unknown',
        shortImpressions: s ? s.impressions : 0,
        shortClicks: s ? s.clicks : 0,
        longImpressions: l ? l.impressions : 0,
        longClicks: l ? l.clicks : 0,
        proposedLabel: config.labelPrefix + tier,
      });
    });
  }

  out.sort(function(a, b) {
    return TIER_ORDER[a.tier] - TIER_ORDER[b.tier] ||
      (a.tier === 'gone_dark' ? b.longClicks - a.longClicks || b.longImpressions - a.longImpressions : 0) ||
      (a.tier === 'seen_not_clicked' ? b.shortImpressions - a.shortImpressions : 0) ||
      a.itemId.localeCompare(b.itemId);
  });

  var eligibleCount = eligibleRows.length;
  var zeroShortCount = eligibleRows.filter(function(r) { return r.zeroShort; }).length;
  var notes = [input.productNote, input.targetingNote].filter(function(n) { return n; });

  var summary = {
    productRecordsRead: keys.length,
    eligibleCount: eligibleCount,
    notEligibleCount: statusCounts.NOT_ELIGIBLE || 0,
    otherStatusCount: (noProducts || accountDark) ? 0 : keys.length - eligibleCount - (statusCounts.NOT_ELIGIBLE || 0),
    zeroShortCount: zeroTiersAllowed ? zeroShortCount : null,
    zeroShortSharePct: zeroTiersAllowed ? pct(zeroShortCount, eligibleCount) : null,
    notTargetedCount: counts.not_targeted,
    neverServedCount: counts.never_served,
    goneDarkCount: counts.gone_dark,
    seenNotClickedCount: counts.seen_not_clicked,
    shortImpressionsTotal: shortAgg.totalImpressions,
    matchedSharePct: matchedSharePct,
    targetingKnown: !!targetedSet,
    noProducts: noProducts,
    accountDark: accountDark,
    lowMatch: lowMatch,
    notes: notes,
  };

  var groups = zeroTiersAllowed ? {
    byBrand: summariseGroups(eligibleRows, 'brand', config),
    byProductType: summariseGroups(eligibleRows, 'productType', config),
  } : { byBrand: [], byProductType: [] };

  var heartbeat = 'Ran ' + windows.short.start + '..' + windows.short.end + ' (long window from ' + windows.long.start + '). ' +
    summary.productRecordsRead + ' product records read, ' + eligibleCount + ' eligible, ' +
    (zeroTiersAllowed ? summary.zeroShortCount + ' eligible with no impressions in ' + config.shortDays + ' days (' + summary.zeroShortSharePct + '%), ' : 'zero-impression tiers refused, ') +
    out.length + ' to review, ' + matchedSharePct + '% of impressions matched to a product record, targeting ' +
    (targetedSet ? 'checked' : 'unknown') + '.' + (notes.length ? ' Notes: ' + notes.join('; ') + '.' : '') +
    ' Read-only: nothing was changed.';

  return { windows: windows, summary: summary, heartbeat: heartbeat, groups: groups, products: out };
}

function formatReportLines(report, maxRows) {
  var s = report.summary;
  var lines = ['Shopping zero-traffic product queue (read-only)', report.heartbeat, ''];
  if (s.noProducts) {
    lines.push('NO PRODUCTS JUDGED: shopping_product returned no records. Check that a Merchant Center account is ' +
      'linked to this Google Ads account and has products.', '');
    return lines;
  }
  if (s.accountDark) {
    lines.push('NO PRODUCTS JUDGED: Shopping and Performance Max recorded no product impressions at all in the short window. ' +
      'That is an account or campaign problem (paused, out of budget, no Merchant Center link on the campaign), not a product one.', '');
    return lines;
  }
  if (s.lowMatch) {
    lines.push('WARNING: only ' + s.matchedSharePct + '% of impressions matched a product record, so item IDs may differ between ' +
      'the product list and the performance report. The zero-impression tiers are refused this run; only seen_not_clicked is listed.', '');
  }
  if (!s.targetingKnown) {
    lines.push('Targeting unknown this run: products no campaign includes are reported as never_served or gone_dark.', '');
  }
  ['byBrand', 'byProductType'].forEach(function(k) {
    var g = report.groups[k];
    if (!g.length) return;
    lines.push((k === 'byBrand' ? 'Brands' : 'Product types (level 1)') + ' with the largest unseen share:');
    g.forEach(function(x) {
      lines.push('  ' + x.name + ': ' + x.zeroTraffic + ' of ' + x.eligible + ' eligible unseen (' + x.zeroTrafficPct + '%)');
    });
    lines.push('');
  });
  if (!report.products.length) {
    lines.push('No product cleared the rules this run.');
    return lines;
  }
  report.products.slice(0, maxRows).forEach(function(p) {
    lines.push('[' + p.tier + '] ' + p.itemId + ' "' + p.title + '" (' + p.status + ', targeted ' + p.targeted + '): ' +
      p.shortImpressions + ' impr / ' + p.shortClicks + ' clicks recent, ' + p.longImpressions + ' impr / ' + p.longClicks +
      ' clicks long window; proposed label ' + p.proposedLabel);
  });
  if (report.products.length > maxRows) {
    lines.push('Omitted ' + (report.products.length - maxRows) + ' lower-priority products.');
  }
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, computeWindows: computeWindows, mapProductRow: mapProductRow,
    mapTargetingRow: mapTargetingRow, mapTrafficRow: mapTrafficRow, normalizeItemId: normalizeItemId,
    channelClause: channelClause, buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
