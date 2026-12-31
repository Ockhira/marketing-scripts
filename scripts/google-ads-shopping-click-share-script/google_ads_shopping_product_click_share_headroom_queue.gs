/**
 * Google Ads Shopping product click-share headroom queue
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Finds the products that already beat your return target but win only a small
 * share of the Google Search clicks they could have had, and says whether the
 * campaign's budget or its bids are holding them back.
 *
 * It reads three reports for enabled Shopping and Performance Max campaigns,
 * over a window that ends a few days ago so recent clicks can convert:
 *   1. cost, clicks, conversions and value per product and network
 *   2. click share and impression share per product
 *   3. each campaign's target ROAS and the impressions it lost to budget and rank
 *
 * The bar for a product is, in this order: CONFIG.targetRoas, the campaign's
 * own target ROAS, or the campaign's average ROAS.
 *
 * Every product in a campaign gets one label:
 *   headroom    beats the bar by strongPct with minConversions, and its click
 *               share is under maxClickShare
 *   share_held  just as strong, but it already wins most of its clicks
 *   no_share    just as strong, but Google returned no click share for it
 *   on_target   at or above the bar, by less than strongPct
 *   weak        enough conversions, or enough spend, and under the bar
 *   unproven    too little data to call
 *
 * Missed clicks = Search clicks / click share - Search clicks. Click share is
 * Google's estimate, and shares under 10% arrive as 0.0999, so those rows are a
 * minimum. The CPC ceiling is value per click divided by the bar: the most an
 * extra click may cost if it is worth as much as today's clicks. Extra clicks
 * often are not, so treat it as an upper limit.
 *
 * It never edits a campaign, product group, listing group, budget, target or
 * bid. Preview covers AdsApp only: email still sends and the Sheet still writes
 * during a preview if they are set below, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing qualifies, so silence means the script stopped.
 */

var CONFIG = {
  lookbackDays: 30,       // Window length.
  endOffsetDays: 3,       // Window ends this many days ago.
  targetRoas: 0,          // 4 means 400%. 0 = use each campaign's target, else its average.
  strongPct: 20,          // How far above the bar a product must be to count as strong.
  minConversions: 5,      // Conversions a product needs before it can be strong.
  maxClickShare: 0.5,     // At or above this, the product already holds its clicks.
  budgetLostPct: 10,      // Impressions lost to budget at or above this: budget is the limit.
  maxRowsToLog: 50,
  emailAddress: '',       // Blank = no email. Sends live even during Preview.
  sheetUrl: '',           // Blank = no Sheet. Clears the active tab, even during Preview.
};

var LABELS = ['headroom', 'share_held', 'no_share', 'on_target', 'weak', 'unproven'];

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var today = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(today, CONFIG);
  var report = buildReport(
    runSearch(performanceQuery(window)).map(mapPerformanceRow),
    runSearch(shareQuery(window)).map(mapShareRow),
    runSearch(campaignQuery(window)).map(mapCampaignRow),
    window, CONFIG);
  formatReportLines(report, CONFIG.maxRowsToLog).forEach(function(line) { Logger.log(line); });
  if (CONFIG.emailAddress) sendEmail(report, CONFIG.emailAddress, AdsApp.currentAccount().getName());
  if (CONFIG.sheetUrl) writeToSheet(report, CONFIG.sheetUrl);
}

function runSearch(query) {
  var rows = [];
  var iterator = AdsApp.search(query);
  while (iterator.hasNext()) rows.push(iterator.next());
  return rows;
}

function sendEmail(report, address, accountName) {
  MailApp.sendEmail(address, 'Shopping click-share headroom: ' + report.summary.byLabel.headroom +
    ' products (' + accountName + ')', formatReportLines(report, CONFIG.maxRowsToLog).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  var headers = ['label', 'campaign', 'itemId', 'title', 'cost', 'conversions', 'value', 'roas', 'bar', 'barFrom',
    'clickSharePct', 'shareIsMinimum', 'missedClicks', 'cpc', 'cpcCeiling', 'limit', 'alsoIn', 'nextStep', 'approve'];
  var body = report.rows.map(function(r) {
    return headers.map(function(h) {
      var v = h === 'alsoIn' ? r.alsoIn.join(', ') : r[h];
      return v === null || v === undefined ? '' : v;
    });
  });
  var first = headers.map(function(h, i) { return i === 0 ? report.heartbeat : ''; });
  var values = [first, headers].concat(body);
  sheet.clearContents();
  sheet.getRange(1, 1, values.length, headers.length).setValues(values);
}

// ---------------------------------------------------------------------------
// Pure logic. No Google services below this line, so it also runs under Node.
// ---------------------------------------------------------------------------

function scope(window) {
  return " WHERE campaign.advertising_channel_type IN ('SHOPPING', 'PERFORMANCE_MAX')" +
    " AND campaign.status = 'ENABLED'" +
    " AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'";
}

function performanceQuery(window) {
  return 'SELECT campaign.id, segments.product_item_id, segments.product_title, segments.ad_network_type,' +
    ' metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value' +
    ' FROM shopping_performance_view' + scope(window) + ' AND metrics.impressions > 0';
}

// Kept apart from the network split: shares cannot be added up across rows.
function shareQuery(window) {
  return 'SELECT campaign.id, segments.product_item_id, metrics.search_click_share,' +
    ' metrics.search_impression_share FROM shopping_performance_view' + scope(window) +
    ' AND metrics.impressions > 0';
}

function campaignQuery(window) {
  return 'SELECT campaign.id, campaign.name, campaign.advertising_channel_type,' +
    ' campaign.target_roas.target_roas, campaign.maximize_conversion_value.target_roas,' +
    ' metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share' +
    ' FROM campaign' + scope(window);
}

function computeWindow(today, config) {
  var p = today.split('-').map(Number);
  var shift = function(days) {
    return new Date(Date.UTC(p[0], p[1] - 1, p[2] - days)).toISOString().slice(0, 10);
  };
  return { start: shift(config.endOffsetDays + config.lookbackDays - 1), end: shift(config.endOffsetDays) };
}

function num(v) { return v === undefined || v === null || v === '' ? null : Number(v); }
function itemKey(id) { return String(id || '').trim().toLowerCase(); }
function round2(v) { return v === null ? null : Math.round(v * 100) / 100; }

function mapPerformanceRow(row) {
  var s = row.segments || {};
  var m = row.metrics || {};
  return { campaignId: String(row.campaign.id), itemId: itemKey(s.productItemId), title: s.productTitle || '',
    network: s.adNetworkType || '', clicks: Number(m.clicks || 0), cost: Number(m.costMicros || 0) / 1e6,
    conversions: Number(m.conversions || 0), value: Number(m.conversionsValue || 0) };
}

function mapShareRow(row) {
  var m = row.metrics || {};
  return { campaignId: String(row.campaign.id), itemId: itemKey((row.segments || {}).productItemId),
    clickShare: num(m.searchClickShare), impressionShare: num(m.searchImpressionShare) };
}

function mapCampaignRow(row) {
  var c = row.campaign;
  var m = row.metrics || {};
  return { id: String(c.id), name: c.name || String(c.id), channel: c.advertisingChannelType || '',
    target: num((c.targetRoas || {}).targetRoas) || num((c.maximizeConversionValue || {}).targetRoas) || null,
    budgetLost: num(m.searchBudgetLostImpressionShare), rankLost: num(m.searchRankLostImpressionShare) };
}

function limitOf(campaign, config) {
  if (campaign.budgetLost === null && campaign.rankLost === null) return 'unknown';
  if ((campaign.budgetLost || 0) * 100 >= config.budgetLostPct) return 'budget';
  return 'bid';
}

function nextStep(row, campaign) {
  if (row.label === 'headroom') {
    if (row.alsoIn.length) return 'Served by another campaign too: decide which one owns it first';
    if (row.limit === 'budget') {
      return 'Budget runs out: ' + (campaign.weakCost > 0 ? 'cut the weak products here (' + round2(campaign.weakCost) +
        ' spent), or ' : '') + 'give this product its own campaign and budget';
    }
    if (row.limit === 'bid') {
      return 'Bids are the limit: put it in a campaign with a lower ROAS target (or raise its product group bid), in small steps';
    }
    return 'Check lost impression share to see whether budget or bids hold it back';
  }
  return {
    share_held: 'Leave bids alone: it already wins most of its clicks',
    no_share: 'Strong, but no click share returned: check the column in the interface',
    on_target: 'Leave it',
    weak: 'Under the bar: review before funding anything else here',
    unproven: 'Wait for more data',
  }[row.label];
}

function buildReport(perfRows, shareRows, campaignRows, window, config) {
  var campaigns = {};
  campaignRows.forEach(function(c) {
    campaigns[c.id] = { id: c.id, name: c.name, channel: c.channel, target: c.target, budgetLost: c.budgetLost,
      rankLost: c.rankLost, cost: 0, value: 0, conversions: 0, weakCost: 0, headroom: 0 };
  });

  var products = {};
  var campaignsOfItem = {};
  var unsplitClicks = 0;
  perfRows.forEach(function(r) {
    var c = campaigns[r.campaignId];
    if (!r.itemId || !c) return;
    var key = r.campaignId + '|' + r.itemId;
    var p = products[key] || (products[key] = { key: key, campaignId: r.campaignId, itemId: r.itemId, title: '',
      clicks: 0, searchClicks: 0, cost: 0, conversions: 0, value: 0 });
    if (!p.title) p.title = r.title;
    p.clicks += r.clicks;
    if (r.network === 'SEARCH') p.searchClicks += r.clicks;
    if (r.network === 'MIXED') unsplitClicks += r.clicks;
    ['cost', 'conversions', 'value'].forEach(function(k) { p[k] += r[k]; c[k] += r[k]; });
    var owners = campaignsOfItem['#' + r.itemId] || (campaignsOfItem['#' + r.itemId] = []);
    if (owners.indexOf(r.campaignId) < 0) owners.push(r.campaignId);
  });

  // Two rows for one product cannot be averaged, so the lower share is kept.
  var shares = {};
  shareRows.forEach(function(r) {
    var key = r.campaignId + '|' + r.itemId;
    if (r.clickShare === null) return;
    if (!shares[key] || r.clickShare < shares[key].clickShare) shares[key] = r;
  });

  var totals = { cost: 0, conversions: 0, value: 0 };
  Object.keys(campaigns).forEach(function(id) {
    var c = campaigns[id];
    c.bar = config.targetRoas || c.target || (c.cost > 0 && c.value > 0 ? c.value / c.cost : null);
    c.barFrom = config.targetRoas ? 'config' : c.target ? 'campaign target' : 'campaign average';
    c.limit = limitOf(c, config);
    totals.cost += c.cost;
    totals.conversions += c.conversions;
    totals.value += c.value;
  });

  var byLabel = {};
  LABELS.forEach(function(l) { byLabel[l] = 0; });
  var noValue = totals.value <= 0;

  var rows = noValue ? [] : Object.keys(products).map(function(key) {
    var p = products[key];
    var c = campaigns[p.campaignId];
    var share = shares[key] || null;
    var roas = p.cost > 0 ? p.value / p.cost : null;
    // What one sale is worth: the product's own, or the campaign average if it has none.
    var averageValue = p.conversions > 0 ? p.value / p.conversions :
      c.conversions > 0 ? c.value / c.conversions : null;
    var label = 'unproven';
    if (c.bar !== null && roas !== null) {
      if (p.conversions >= config.minConversions) {
        if (roas < c.bar) label = 'weak';
        else if (roas < c.bar * (1 + config.strongPct / 100)) label = 'on_target';
        else if (!share) label = 'no_share';
        else label = share.clickShare < config.maxClickShare ? 'headroom' : 'share_held';
      } else if (roas < c.bar && averageValue !== null &&
          p.cost * c.bar >= config.minConversions * averageValue) {
        // Spent enough to have paid for minConversions orders at the bar.
        label = 'weak';
      }
    }
    byLabel[label]++;
    if (label === 'weak') c.weakCost += p.cost;
    if (label === 'headroom') c.headroom++;
    var missed = share && share.clickShare > 0 && p.searchClicks > 0 ?
      p.searchClicks / share.clickShare - p.searchClicks : null;
    var valuePerClick = p.clicks > 0 ? p.value / p.clicks : null;
    return {
      label: label, campaignId: c.id, campaign: c.name, itemId: p.itemId, title: p.title,
      clicks: p.clicks, searchClicks: p.searchClicks, cost: round2(p.cost), conversions: round2(p.conversions),
      value: round2(p.value), roas: round2(roas), bar: round2(c.bar), barFrom: c.barFrom,
      clickSharePct: share ? round2(share.clickShare * 100) : null,
      shareIsMinimum: share ? share.clickShare < 0.1 : false,
      missedClicks: missed === null ? null : Math.round(missed),
      cpc: p.clicks > 0 ? round2(p.cost / p.clicks) : null,
      cpcCeiling: valuePerClick !== null && c.bar ? round2(valuePerClick / c.bar) : null,
      limit: c.limit,
      alsoIn: campaignsOfItem['#' + p.itemId].filter(function(id) { return id !== c.id; })
        .map(function(id) { return campaigns[id].name; }),
      rank: (missed || 0) * (valuePerClick || 0),
    };
  });
  rows.forEach(function(r) { r.nextStep = nextStep(r, campaigns[r.campaignId]); });
  // Headroom first by missed clicks x value per click; the rest by cost.
  rows.sort(function(a, b) {
    return LABELS.indexOf(a.label) - LABELS.indexOf(b.label) ||
      (a.label === 'headroom' ? b.rank - a.rank : 0) || b.cost - a.cost ||
      (a.campaignId + a.itemId < b.campaignId + b.itemId ? -1 : 1);
  });
  rows.forEach(function(r) { delete r.rank; });

  var campaignList = Object.keys(campaigns).map(function(id) {
    var c = campaigns[id];
    return { campaign: c.name, channel: c.channel, cost: round2(c.cost),
      roas: c.cost > 0 ? round2(c.value / c.cost) : null, bar: round2(c.bar), barFrom: c.barFrom,
      budgetLostPct: c.budgetLost === null ? null : round2(c.budgetLost * 100),
      rankLostPct: c.rankLost === null ? null : round2(c.rankLost * 100),
      limit: c.limit, headroom: c.headroom, weakCost: round2(c.weakCost) };
  }).filter(function(c) { return c.cost > 0; }).sort(function(a, b) { return b.cost - a.cost; });

  var headroomCost = 0;
  var weakCost = 0;
  rows.forEach(function(r) {
    if (r.label === 'headroom') headroomCost += r.cost;
    if (r.label === 'weak') weakCost += r.cost;
  });
  var pctOfCost = function(v) { return totals.cost > 0 ? round2(100 * v / totals.cost) : 0; };

  var notes = [];
  if (!Object.keys(products).length) {
    notes.push('No product impressions in enabled Shopping or Performance Max campaigns in this window.');
  } else if (noValue) {
    notes.push('No conversion value recorded, so ROAS cannot be judged. Nothing was labelled.');
  } else {
    if (!Object.keys(shares).length) notes.push('Google returned no click share for any product. Check the Click share column in the interface.');
    if (byLabel.no_share) notes.push(byLabel.no_share + ' strong product(s) came back without a click share.');
    if (unsplitClicks) notes.push(unsplitClicks + ' clicks arrived with network MIXED and are left out of missed clicks.');
    if (rows.some(function(r) { return r.label === 'headroom' && r.shareIsMinimum; })) {
      notes.push('Click share under 10% is reported as 9.99%, so missed clicks marked "at least" are a minimum.');
    }
    if (campaignList.some(function(c) { return c.barFrom === 'campaign average'; })) {
      notes.push('Campaigns without a target of their own are judged against their average ROAS. Portfolio targets are not read: set targetRoas if you use one.');
    }
  }

  var summary = { products: rows.length, campaigns: campaignList.length, cost: round2(totals.cost),
    value: round2(totals.value), roas: totals.cost > 0 ? round2(totals.value / totals.cost) : null, byLabel: byLabel,
    headroomCost: round2(headroomCost), headroomCostPct: pctOfCost(headroomCost),
    weakCost: round2(weakCost), weakCostPct: pctOfCost(weakCost) };
  var heartbeat = 'Ran ' + window.start + '..' + window.end + '. ' + summary.products + ' product rows in ' +
    summary.campaigns + ' campaigns, cost ' + summary.cost + ', ROAS ' + (summary.roas === null ? 'n/a' : summary.roas) +
    '. ' + byLabel.headroom + ' with headroom (' + summary.headroomCostPct + '% of cost), ' + byLabel.weak +
    ' weak (' + summary.weakCostPct + '% of cost), ' + byLabel.share_held + ' already holding their clicks. ' +
    'Read-only: nothing was changed.';
  return { window: window, heartbeat: heartbeat, summary: summary, notes: notes, campaigns: campaignList, rows: rows };
}

function show(v, suffix) { return v === null ? 'n/a' : v + (suffix || ''); }

function formatReportLines(report, maxRows) {
  var lines = [report.heartbeat];
  report.notes.forEach(function(n) { lines.push('Note: ' + n); });
  lines.push('');
  report.campaigns.forEach(function(c) {
    lines.push('Campaign "' + c.campaign + '": cost ' + c.cost + ' | ROAS ' + show(c.roas) + ' | bar ' + show(c.bar) + ' (' +
      c.barFrom + ') | lost to budget ' + show(c.budgetLostPct, '%') + ', to rank ' + show(c.rankLostPct, '%') +
      ' | limit: ' + c.limit + ' | headroom ' + c.headroom + ', weak spend ' + c.weakCost);
  });
  lines.push('');
  report.rows.slice(0, maxRows).forEach(function(r) {
    lines.push('[' + r.label + '] ' + r.itemId + ' "' + r.title + '" in ' + r.campaign + ' | cost ' + r.cost + ', ' +
      r.conversions + ' conv, ROAS ' + show(r.roas) + ' against ' + show(r.bar) + ' | click share ' +
      (r.shareIsMinimum ? 'under 10%' : show(r.clickSharePct, '%')) + ', missed clicks ' +
      (r.shareIsMinimum && r.missedClicks !== null ? 'at least ' : '') + show(r.missedClicks) + ' | CPC ' + show(r.cpc) +
      ', ceiling ' + show(r.cpcCeiling) + (r.alsoIn.length ? ' | also in ' + r.alsoIn.join(', ') : '') +
      ' | Next: ' + r.nextStep);
  });
  if (report.rows.length > maxRows) lines.push((report.rows.length - maxRows) + ' more rows not shown.');
  lines.push('', 'Before acting: check stock and margin, move one product at a time, and compare its ROAS two weeks later. ' +
    'Missed clicks rest on Google\'s estimate and extra clicks usually cost more. This report changes nothing.');
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = { CONFIG: CONFIG, computeWindow: computeWindow, performanceQuery: performanceQuery,
    shareQuery: shareQuery, campaignQuery: campaignQuery, mapPerformanceRow: mapPerformanceRow,
    mapShareRow: mapShareRow, mapCampaignRow: mapCampaignRow, buildReport: buildReport,
    formatReportLines: formatReportLines };
}
