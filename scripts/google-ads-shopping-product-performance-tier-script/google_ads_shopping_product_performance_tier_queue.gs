/**
 * Google Ads Shopping product performance tier queue
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Sorts the products that Shopping and Performance Max actually advertised
 * into four performance tiers against a ROAS target, and lists only the
 * products whose proposed tier differs from the custom label they carry
 * today. The list is what you would change in a supplemental feed if you split
 * campaigns by product performance ("hero / sidekick / villain / zombie"
 * segmentation). It reads two things Google Ads already holds:
 *   1. cost, clicks, conversions and conversion value per product over one
 *      window that ends a few days ago, so recent conversions have had time to
 *      arrive (shopping_performance_view);
 *   2. the value each product carries today in one custom label slot
 *      (shopping_product.custom_attributeN at account scope).
 *
 * Tiers, for products with at least CONFIG.minClicks clicks in the window:
 *   hero      at least heroMinConversions conversions and ROAS at or above target
 *   sidekick  between the villain line and target, or above target on too few conversions
 *   villain   ROAS below sidekickRoasFactor x target (including zero conversions)
 *             AND cost at least villainMinCostFactor x the account's cost per conversion
 *   unproven  under minClicks clicks, or under the villain line on too little cost to judge
 *
 * Products with no impressions have no row in the product report and are not
 * tiered here. The zero-traffic product script covers them.
 *
 * Hysteresis: a product already labelled with a tier needs to cross that
 * tier's line by hysteresisPct before the script proposes moving it, so a
 * product sitting on a line does not flip label every week.
 *
 * Refusals: no product rows at all, conversion values missing (ROAS cannot be
 * computed), or fewer than minAccountConversions conversions in the window.
 * Each refusal says why and lists nothing.
 *
 * It never edits a feed, label, listing group, product set, bid or budget. The
 * Sheet output puts the item ID and the proposed label in the first two
 * columns so approved rows can be copied into your own supplemental feed by
 * hand. Do not connect the output Sheet itself as a supplemental feed: every
 * scheduled run would then move products between campaigns unattended.
 *
 * Preview covers every AdsApp call below, but email still sends and the Sheet
 * still writes during a preview if CONFIG.emailAddress or CONFIG.sheetUrl are
 * set, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing changed, so a silent schedule means something broke.
 */

var CONFIG = {
  lookbackDays: 60,                // Window length.
  endOffsetDays: 3,                // Window ends this many days ago, so recent clicks have had time to convert. Raise it for long buying cycles.
  channelTypes: ['SHOPPING', 'PERFORMANCE_MAX'],
  targetRoas: 0,                   // Conversion value / cost, e.g. 4 for 400%. 0 = use the account's own ROAS over the window, and say so.
  minClicks: 30,                   // Clicks a product needs before it is judged at all.
  heroMinConversions: 3,           // Conversions a product needs to be a hero.
  sidekickRoasFactor: 0.5,         // Villain line = this x target.
  villainMinCostFactor: 1.0,       // A villain must have spent at least this x the account's cost per conversion.
  hysteresisPct: 10,               // A labelled product must cross its own tier's line by this much to be moved.
  minAccountConversions: 20,       // Fewer conversions than this in the window and nothing is tiered.
  labelSlot: 0,                    // Which custom label (0-4) holds the tier today. -1 = do not read current labels.
  labelValues: { hero: 'hero', sidekick: 'sidekick', villain: 'villain', unproven: 'unproven' },
  maxRowsToLog: 100,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

var TIERS = ['hero', 'sidekick', 'villain', 'unproven'];
var CHANGE_ORDER = { villain: 0, hero: 1, sidekick: 2, unproven: 3 };

var FIRST_CHECKS = 'Before copying labels: check that the window covers a normal trading period (a sale or a stock-out ' +
  'skews it), that conversion values are real revenue rather than a fixed value per conversion, and that each ' +
  'villain is not a product that sells through other channels or brings first-time customers. Performance Max ' +
  'product rows only carry the conversions Google attributes to a product.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var perfRows = fetchPerformanceRows(window, CONFIG.channelTypes).map(mapPerformanceRow);
  var labels = CONFIG.labelSlot >= 0 ? fetchCurrentLabels(CONFIG.labelSlot) : { rows: null, note: 'current labels not read (labelSlot -1)' };

  var report = buildReport({
    perfRows: perfRows,
    labelRows: labels.rows ? labels.rows.map(function(r) { return mapLabelRow(r, CONFIG.labelSlot); }) : null,
    labelNote: labels.note,
  }, window, CONFIG);

  logReport(report);
  if (CONFIG.emailAddress) {
    sendEmail(report, CONFIG.emailAddress, AdsApp.currentAccount().getName());
  }
  if (CONFIG.sheetUrl) {
    writeToSheet(report, CONFIG.sheetUrl, CONFIG.labelSlot);
  }
}

// ---------------------------------------------------------------------------
// AdsApp / MailApp / SpreadsheetApp boundary. Thin on purpose.
// ---------------------------------------------------------------------------

function channelClause(channelTypes) {
  return 'campaign.advertising_channel_type IN (' + channelTypes.map(function(c) { return "'" + c + "'"; }).join(', ') + ')';
}

function performanceQuery(window, channelTypes) {
  return [
    'SELECT segments.product_item_id, segments.product_title, metrics.impressions, metrics.clicks,',
    'metrics.cost_micros, metrics.conversions, metrics.conversions_value',
    'FROM shopping_performance_view',
    'WHERE ' + channelClause(channelTypes),
    'AND metrics.impressions > 0',
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
}

// Any campaign status: spend in a campaign paused since still counts.
function fetchPerformanceRows(window, channelTypes) {
  return runSearch(performanceQuery(window, channelTypes));
}

// Account scope returns every product in the linked Merchant Center accounts.
// If the runtime rejects the query, current labels become unknown and every
// judged product is listed.
function fetchCurrentLabels(slot) {
  var query = 'SELECT shopping_product.item_id, shopping_product.custom_attribute' + slot + ' FROM shopping_product';
  try {
    return { rows: runSearch(query), note: '' };
  } catch (e) {
    Logger.log('Current-label query failed (' + e + '); every judged product is listed this run.');
    return { rows: null, note: 'current-label query failed' };
  }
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
  var subject = 'Shopping product tiers: ' + report.changes.length + ' label changes proposed' +
    (s.refused ? ' (refused: ' + s.refused + ')' : ', villains ' + s.tiers.villain.costSharePct + '% of spend') +
    ' (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl, slot) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var labelHeader = 'custom_label_' + (slot >= 0 ? slot : 0);
  var headers = [
    'id', labelHeader, 'currentLabel', 'proposedTier', 'title', 'clicks', 'cost',
    'conversions', 'conversionValue', 'roas', 'approve',
  ];
  var body = report.changes.map(function(c) {
    return [c.itemId, c.proposedLabel, c.currentLabel, c.tier, c.title, c.clicks, c.cost,
      c.conversions, c.conversionValue, c.roas === null ? '' : c.roas, ''];
  });
  var pad = function(row) { while (row.length < headers.length) row.push(''); return row; };
  var values = [
    pad(['Heartbeat', report.heartbeat]),
    pad(['Review each row and mark approve. Copy approved id and ' + labelHeader + ' cells into your own supplemental feed by hand. Do not connect this sheet as a feed.']),
  ].concat([headers]).concat(body);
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
  return { start: addDaysYmd(end, -(config.lookbackDays - 1)), end: end };
}

function mapPerformanceRow(row) {
  var s = row.segments || {};
  var m = row.metrics || {};
  return {
    itemId: s.productItemId,
    title: s.productTitle || '',
    clicks: Number(m.clicks || 0),
    costMicros: Number(m.costMicros || 0),
    conversions: Number(m.conversions || 0),
    conversionValue: Number(m.conversionsValue || 0),
  };
}

function mapLabelRow(row, slot) {
  var p = row.shoppingProduct || {};
  return { itemId: p.itemId, label: p['customAttribute' + slot] || '' };
}

/** Item IDs are compared trimmed and lower-cased: performance rows and product records can differ in case. */
function normalizeItemId(id) { return String(id || '').trim().toLowerCase(); }
function normalizeLabel(v) { return String(v || '').trim().toLowerCase(); }

function round1(value) { return Math.round(value * 10) / 10; }
function round2(value) { return Math.round(value * 100) / 100; }
function pct(part, whole) { return whole > 0 ? round1(100 * part / whole) : 0; }

/** Sums performance per item across campaigns and rows. Keeps the first non-empty title. */
function aggregatePerformance(rows) {
  var byItem = {};
  rows.forEach(function(r) {
    var key = normalizeItemId(r.itemId);
    if (!key) return;
    var a = byItem[key] || (byItem[key] = { itemId: key, title: '', clicks: 0, costMicros: 0, conversions: 0, conversionValue: 0 });
    if (!a.title && r.title) a.title = r.title;
    a.clicks += r.clicks;
    a.costMicros += r.costMicros;
    a.conversions += r.conversions;
    a.conversionValue += r.conversionValue;
  });
  return byItem;
}

/** Maps a raw label value to a tier name, 'none' for blank, 'other' for anything else. */
function labelToTier(raw, labelValues) {
  var v = normalizeLabel(raw);
  if (!v) return 'none';
  for (var i = 0; i < TIERS.length; i++) {
    if (normalizeLabel(labelValues[TIERS[i]]) === v) return TIERS[i];
  }
  return 'other';
}

/**
 * Lines a product is judged against. The tier a product already holds gets
 * the benefit of the hysteresis margin; the other lines stay where they are.
 */
function linesFor(currentTier, target, config) {
  var h = config.hysteresisPct / 100;
  var heroLine = target;
  var villainLine = target * config.sidekickRoasFactor;
  if (currentTier === 'hero') heroLine = target * (1 - h);
  if (currentTier === 'villain') villainLine = villainLine * (1 + h);
  if (currentTier === 'sidekick') { heroLine = target * (1 + h); villainLine = villainLine * (1 - h); }
  return { heroLine: heroLine, villainLine: villainLine };
}

function classify(p, currentTier, target, villainMinCost, config) {
  if (p.clicks < config.minClicks) return 'unproven';
  var roas = p.cost > 0 ? p.conversionValue / p.cost : (p.conversionValue > 0 ? Infinity : 0);
  var lines = linesFor(currentTier, target, config);
  if (p.conversions >= config.heroMinConversions && roas >= lines.heroLine) return 'hero';
  if (roas < lines.villainLine) return p.cost >= villainMinCost ? 'villain' : 'unproven';
  return 'sidekick';
}

/** The tier the product would get with no hysteresis, used to count how many were held in place. */
function classifyPlain(p, target, villainMinCost, config) {
  return classify(p, 'none', target, villainMinCost, config);
}

/**
 * input: { perfRows, labelRows (array or null), labelNote }
 */
function buildReport(input, window, config) {
  var byItem = aggregatePerformance(input.perfRows);
  var keys = Object.keys(byItem).sort();

  var labels = null;
  if (input.labelRows) {
    labels = {};
    input.labelRows.forEach(function(r) { var k = normalizeItemId(r.itemId); if (k) labels[k] = r.label; });
  }

  var totals = { cost: 0, clicks: 0, conversions: 0, conversionValue: 0 };
  keys.forEach(function(k) {
    var a = byItem[k];
    a.cost = a.costMicros / 1e6;
    totals.cost += a.cost;
    totals.clicks += a.clicks;
    totals.conversions += a.conversions;
    totals.conversionValue += a.conversionValue;
  });

  var accountRoas = totals.cost > 0 ? round2(totals.conversionValue / totals.cost) : null;
  var target = config.targetRoas > 0 ? config.targetRoas : accountRoas;
  var targetSource = config.targetRoas > 0 ? 'set in CONFIG' : 'account ROAS over the window';
  var accountCpa = totals.conversions > 0 ? totals.cost / totals.conversions : null;
  var villainMinCost = accountCpa !== null ? accountCpa * config.villainMinCostFactor : null;

  var refused = '';
  if (keys.length === 0) refused = 'no_product_rows';
  else if (totals.conversionValue <= 0) refused = 'conversion_values_missing';
  else if (totals.conversions < config.minAccountConversions) refused = 'too_few_conversions';

  var tiers = {};
  TIERS.forEach(function(t) { tiers[t] = { count: 0, cost: 0, conversionValue: 0, costSharePct: 0, valueSharePct: 0 }; });
  var changes = [];
  var heldByHysteresis = 0;
  var unlabelledInCatalogue = 0;
  var notInCatalogue = 0;

  if (!refused) {
    keys.forEach(function(k) {
      var a = byItem[k];
      var rawLabel = labels ? (Object.prototype.hasOwnProperty.call(labels, k) ? labels[k] : null) : null;
      if (labels && rawLabel === null) notInCatalogue++;
      var currentTier = !labels ? 'unknown' : (rawLabel === null ? 'missing' : labelToTier(rawLabel, config.labelValues));
      if (currentTier === 'none') unlabelledInCatalogue++;
      var tier = classify(a, currentTier, target, villainMinCost, config);
      if (tier !== classifyPlain(a, target, villainMinCost, config)) heldByHysteresis++;
      var t = tiers[tier];
      t.count++;
      t.cost += a.cost;
      t.conversionValue += a.conversionValue;
      if (currentTier === tier) return;
      changes.push({
        itemId: a.itemId,
        title: a.title,
        currentLabel: labels ? (rawLabel === null ? '(not in catalogue)' : (normalizeLabel(rawLabel) || '(blank)')) : 'unknown',
        tier: tier,
        proposedLabel: config.labelValues[tier],
        clicks: a.clicks,
        cost: round2(a.cost),
        conversions: round2(a.conversions),
        conversionValue: round2(a.conversionValue),
        roas: a.cost > 0 ? round2(a.conversionValue / a.cost) : null,
      });
    });
    TIERS.forEach(function(name) {
      var t = tiers[name];
      t.costSharePct = pct(t.cost, totals.cost);
      t.valueSharePct = pct(t.conversionValue, totals.conversionValue);
      t.cost = round2(t.cost);
      t.conversionValue = round2(t.conversionValue);
    });
  }

  changes.sort(function(a, b) {
    return CHANGE_ORDER[a.tier] - CHANGE_ORDER[b.tier] ||
      (a.tier === 'hero' ? b.conversionValue - a.conversionValue : b.cost - a.cost) ||
      a.itemId.localeCompare(b.itemId);
  });

  var notes = [input.labelNote].filter(function(n) { return n; });
  var summary = {
    productsWithTraffic: keys.length,
    cost: round2(totals.cost),
    conversions: round2(totals.conversions),
    conversionValue: round2(totals.conversionValue),
    accountRoas: accountRoas,
    targetRoas: target,
    targetSource: targetSource,
    villainMinCost: villainMinCost === null ? null : round2(villainMinCost),
    tiers: tiers,
    changeCount: changes.length,
    heldByHysteresis: heldByHysteresis,
    unlabelledCount: unlabelledInCatalogue,
    notInCatalogueCount: notInCatalogue,
    labelsKnown: !!labels,
    refused: refused,
    notes: notes,
  };

  var heartbeat = 'Ran ' + window.start + '..' + window.end + '. ' + keys.length + ' products with impressions, cost ' +
    summary.cost + ', ' + summary.conversions + ' conversions, account ROAS ' + (accountRoas === null ? 'n/a' : accountRoas) + '. ' +
    (refused ? 'Tiering refused (' + refused + '). ' :
      'Target ROAS ' + target + ' (' + targetSource + '). Hero ' + tiers.hero.count + ', sidekick ' + tiers.sidekick.count +
      ', villain ' + tiers.villain.count + ' (' + tiers.villain.costSharePct + '% of spend), unproven ' + tiers.unproven.count + '. ' +
      changes.length + ' label changes proposed, ' + heldByHysteresis + ' held by hysteresis, current labels ' +
      (labels ? 'read' : 'unknown') + '. ') +
    (notes.length ? 'Notes: ' + notes.join('; ') + '. ' : '') +
    'Read-only: nothing was changed.';

  return { window: window, summary: summary, heartbeat: heartbeat, changes: changes };
}

function formatReportLines(report, maxRows) {
  var s = report.summary;
  var lines = ['Shopping product performance tier queue (read-only)', report.heartbeat, ''];
  if (s.refused === 'no_product_rows') {
    lines.push('NOTHING TIERED: Shopping and Performance Max recorded no product impressions in the window. ' +
      'Check that campaigns ran and that a Merchant Center account is linked.', '');
    return lines;
  }
  if (s.refused === 'conversion_values_missing') {
    lines.push('NOTHING TIERED: products recorded no conversion value, so ROAS cannot be computed. ' +
      'Check that purchase conversions pass a value, or tier on CPA with another tool.', '');
    return lines;
  }
  if (s.refused === 'too_few_conversions') {
    lines.push('NOTHING TIERED: only ' + s.conversions + ' conversions in the window, under the ' +
      'minAccountConversions floor. Lengthen lookbackDays or lower the floor knowingly.', '');
    return lines;
  }
  if (!s.labelsKnown) {
    lines.push('Current labels unknown this run: every judged product is listed as a change.', '');
  }
  lines.push('Tier          products   spend share   value share');
  TIERS.forEach(function(t) {
    var x = s.tiers[t];
    lines.push('  ' + (t + '          ').slice(0, 10) + '  ' + String(x.count).padStart(6) + '   ' +
      (x.costSharePct + '%').padStart(9) + '   ' + (x.valueSharePct + '%').padStart(9));
  });
  lines.push('');
  if (s.labelsKnown && s.unlabelledCount) {
    lines.push(s.unlabelledCount + ' judged products have a blank custom_label slot today.', '');
  }
  if (!report.changes.length) {
    lines.push('No label change proposed this run.');
    return lines;
  }
  report.changes.slice(0, maxRows).forEach(function(c) {
    lines.push('[' + c.currentLabel + ' -> ' + c.proposedLabel + '] ' + c.itemId + ' "' + c.title + '": ' +
      c.clicks + ' clicks, cost ' + c.cost + ', ' + c.conversions + ' conv, value ' + c.conversionValue +
      ', ROAS ' + (c.roas === null ? 'n/a' : c.roas));
  });
  if (report.changes.length > maxRows) {
    lines.push('Omitted ' + (report.changes.length - maxRows) + ' lower-priority changes.');
  }
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, computeWindow: computeWindow, mapPerformanceRow: mapPerformanceRow,
    mapLabelRow: mapLabelRow, labelToTier: labelToTier, linesFor: linesFor, performanceQuery: performanceQuery,
    channelClause: channelClause, buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
