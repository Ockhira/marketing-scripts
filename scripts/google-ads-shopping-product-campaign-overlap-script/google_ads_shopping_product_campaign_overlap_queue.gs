/**
 * Google Ads Shopping product campaign-overlap queue
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Finds products that more than one Shopping or Performance Max campaign
 * served in the same window, and for each one says which campaign should own
 * the product and which route is paying more for the same sales.
 *
 * Google enters only one ad per product from an account into each auction, so
 * overlap does not mean bidding against yourself on price. It means you do not
 * choose which campaign pays. Between Standard Shopping campaigns, campaign
 * priority decides whose bid is used. Between Performance Max and Standard
 * Shopping, since Google's late-2024 change, the campaign with the higher Ad
 * Rank serves. A broad Performance Max campaign can then take a product's
 * traffic at a worse return than the Shopping campaign built for it, or the
 * other way round.
 *
 * It reads one report: cost, clicks, conversions and conversion value per
 * campaign and product from shopping_performance_view, over a window that ends
 * a few days ago so recent clicks have had time to convert, plus each
 * campaign's Shopping priority where the runtime returns it.
 *
 * For each product served by two or more campaigns:
 *   owner         the campaign named first in CONFIG.preferredCampaigns that
 *                 served it; otherwise the route with the best ROAS (or CPA
 *                 when the account records no conversion value) among routes
 *                 with at least minRouteClicks clicks and minOwnerConversions
 *                 conversions.
 *   leak route    any other route with minRouteClicks clicks whose ROAS is
 *                 leakGapPct worse than the owner's (CPA leakGapPct higher),
 *                 or that has no conversions after spending at least the
 *                 owner's cost per conversion.
 *   excess        the leak route's cost minus what the owner's return would
 *                 have needed to buy the same value (or conversions). An
 *                 estimate: the owner may not have won those auctions.
 *
 * Products are filed as:
 *   route_leak         at least one leak route; listed, largest excess first
 *   preferred_beaten   your preferred owner is itself leakGapPct worse than
 *                      another route that cleared the owner floors
 *   unproven_split     served by 2+ campaigns, no route has the conversions to
 *                      be owner; listed by overlap cost
 *   comparable_split   served by 2+ campaigns, returns within the gap; counted
 *
 * Refusals: no product rows, or fewer than minAccountConversions conversions in
 * the window. Each refusal says why and lists nothing.
 *
 * It never edits a listing group, product group, product set, priority, bid,
 * budget or feed. The Sheet output has an empty approve column; exclusions are
 * made by hand.
 *
 * Preview covers every AdsApp call below, but email still sends and the Sheet
 * still writes during a preview if CONFIG.emailAddress or CONFIG.sheetUrl are
 * set, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing overlaps, so a silent schedule means something broke.
 */

var CONFIG = {
  lookbackDays: 30,                // Window length.
  endOffsetDays: 3,                // Window ends this many days ago, so recent clicks have had time to convert.
  channelTypes: ['SHOPPING', 'PERFORMANCE_MAX'],
  preferredCampaigns: [],          // Campaign names in order of preference. A listed campaign that served the product owns it. [] = owner by results.
  metric: 'auto',                  // 'roas', 'cpa', or 'auto' (ROAS when the window has conversion value, else CPA).
  minRouteClicks: 20,              // Clicks a route needs before it is judged.
  minOwnerConversions: 3,          // Conversions a route needs to be chosen as owner by results.
  leakGapPct: 30,                  // A route this much worse than the owner is a leak.
  minAccountConversions: 10,       // Fewer conversions than this in the window and nothing is judged.
  maxRowsToLog: 100,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

var TIER_ORDER = { route_leak: 0, preferred_beaten: 1, unproven_split: 2 };
var PRIORITY_NAMES = ['low', 'medium', 'high'];

var FIRST_CHECKS = 'Before excluding anything: check that the owner campaign has the budget to take the extra ' +
  'traffic (an owner that is budget-limited will not win more auctions), that the window covers a normal trading ' +
  'period, and that the leak route is not deliberately prospecting (a new-customer goal or a broad catalogue test). ' +
  'Performance Max product rows only carry the conversions Google attributes to a product.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var fetched = fetchRows(window, CONFIG.channelTypes);
  var report = buildReport({ rows: fetched.rows.map(mapRow), note: fetched.note }, window, CONFIG);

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

function performanceQuery(window, channelTypes, withPriority) {
  return [
    'SELECT campaign.id, campaign.name, campaign.advertising_channel_type,',
    withPriority ? 'campaign.shopping_setting.campaign_priority,' : '',
    'segments.product_item_id, segments.product_title, metrics.impressions, metrics.clicks,',
    'metrics.cost_micros, metrics.conversions, metrics.conversions_value',
    'FROM shopping_performance_view',
    'WHERE ' + channelClause(channelTypes),
    'AND metrics.impressions > 0',
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].filter(function(s) { return s; }).join(' ');
}

// Any campaign status: spend in a campaign paused since still counts.
// If the runtime rejects the priority field, the query runs again without it
// and same-priority notes are skipped.
function fetchRows(window, channelTypes) {
  try {
    return { rows: runSearch(performanceQuery(window, channelTypes, true)), note: '' };
  } catch (e) {
    Logger.log('Query with campaign priority failed (' + e + '); retrying without it.');
    return { rows: runSearch(performanceQuery(window, channelTypes, false)), note: 'campaign priority not read' };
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
  var subject = 'Shopping product overlap: ' + (s.refused ? 'refused (' + s.refused + ')' :
    s.tiers.route_leak + ' products leaking, est. excess ' + s.estimatedExcess) + ' (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = ['tier', 'itemId', 'title', 'owner', 'ownerReason', 'route', 'routeType', 'verdict', 'clicks', 'cost',
    'conversions', 'conversionValue', 'roas', 'cpa', 'estimatedExcess', 'suggestedAction', 'approve'];
  var body = [];
  report.items.forEach(function(it) {
    it.routes.forEach(function(r) {
      body.push([it.tier, it.itemId, it.title, it.owner || '', it.ownerReason, r.campaignName, r.channel, r.verdict,
        r.clicks, r.cost, r.conversions, r.conversionValue, r.roas === null ? '' : r.roas, r.cpa === null ? '' : r.cpa,
        r.excess || '', r.action || '', '']);
    });
  });
  var pad = function(row) { while (row.length < headers.length) row.push(''); return row; };
  var values = [
    pad(['Heartbeat', report.heartbeat]),
    pad(['Review each leak row and mark approve. Exclude approved items from the leak campaign by hand.']),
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

/** Priority comes back as a number (0, 1, 2) or is absent for Performance Max. */
function mapRow(row) {
  var c = row.campaign || {};
  var s = row.segments || {};
  var m = row.metrics || {};
  var ss = c.shoppingSetting || {};
  var p = ss.campaignPriority;
  return {
    campaignId: String(c.id || ''),
    campaignName: c.name || '',
    channel: c.advertisingChannelType || '',
    priority: p === undefined || p === null || p === '' ? null : Number(p),
    itemId: s.productItemId,
    title: s.productTitle || '',
    clicks: Number(m.clicks || 0),
    costMicros: Number(m.costMicros || 0),
    conversions: Number(m.conversions || 0),
    conversionValue: Number(m.conversionsValue || 0),
  };
}

/** Item IDs are compared trimmed and lower-cased: rows can differ in case. */
function normalizeItemId(id) { return String(id || '').trim().toLowerCase(); }

function round2(value) { return Math.round(value * 100) / 100; }
function pct(part, whole) { return whole > 0 ? Math.round(1000 * part / whole) / 10 : 0; }

/** Sums rows per item and campaign. */
function aggregate(rows) {
  var byItem = {};
  rows.forEach(function(r) {
    var key = normalizeItemId(r.itemId);
    if (!key || !r.campaignId) return;
    var item = byItem[key] || (byItem[key] = { itemId: key, title: '', routes: {} });
    if (!item.title && r.title) item.title = r.title;
    var route = item.routes[r.campaignId] || (item.routes[r.campaignId] = {
      campaignId: r.campaignId, campaignName: r.campaignName, channel: r.channel, priority: r.priority,
      clicks: 0, costMicros: 0, conversions: 0, conversionValue: 0,
    });
    route.clicks += r.clicks;
    route.costMicros += r.costMicros;
    route.conversions += r.conversions;
    route.conversionValue += r.conversionValue;
  });
  return byItem;
}

function routeRoas(r) { return r.cost > 0 ? r.conversionValue / r.cost : null; }
function routeCpa(r) { return r.conversions > 0 ? r.cost / r.conversions : null; }

/** Higher is better in both modes. A route with no conversions scores lowest. */
function efficiency(r, mode) {
  if (mode === 'roas') return r.cost > 0 ? r.conversionValue / r.cost : (r.conversionValue > 0 ? Infinity : 0);
  return r.conversions > 0 ? -(r.cost / r.conversions) : -Infinity;
}

/** True when route a is leakGapPct worse than route b. */
function worseByGap(a, b, mode, gapPct) {
  var g = gapPct / 100;
  if (mode === 'roas') {
    var ra = routeRoas(a) || 0;
    var rb = routeRoas(b) || 0;
    return ra < rb * (1 - g);
  }
  var ca = routeCpa(a);
  var cb = routeCpa(b);
  if (cb === null) return false;
  if (ca === null) return true;
  return ca > cb * (1 + g);
}

function qualifiesAsOwner(r, config) {
  return r.clicks >= config.minRouteClicks && r.conversions >= config.minOwnerConversions;
}

function pickOwner(routes, mode, config) {
  var prefs = (config.preferredCampaigns || []).map(function(n) { return String(n).trim().toLowerCase(); });
  for (var i = 0; i < prefs.length; i++) {
    for (var j = 0; j < routes.length; j++) {
      if (routes[j].campaignName.trim().toLowerCase() === prefs[i]) return { route: routes[j], reason: 'preferred' };
    }
  }
  var qualified = routes.filter(function(r) { return qualifiesAsOwner(r, config); });
  if (!qualified.length) return { route: null, reason: 'no route has ' + config.minOwnerConversions + '+ conversions' };
  qualified.sort(function(a, b) {
    return efficiency(b, mode) - efficiency(a, mode) || b.conversions - a.conversions || a.campaignId.localeCompare(b.campaignId);
  });
  return { route: qualified[0], reason: 'best ' + (mode === 'roas' ? 'ROAS' : 'CPA') };
}

function isStandardShopping(r) { return r.channel === 'SHOPPING'; }

function suggestAction(leak, owner) {
  if (isStandardShopping(leak) && isStandardShopping(owner)) {
    if (leak.priority !== null && owner.priority !== null && leak.priority >= owner.priority) {
      return 'Exclude the item from "' + leak.campaignName + '", or raise "' + owner.campaignName + '" above its ' +
        PRIORITY_NAMES[leak.priority] + ' priority.';
    }
    return 'Exclude the item from "' + leak.campaignName + '"; priority already favours the owner, so the leak ' +
      'takes traffic when the owner does not bid or runs out of budget.';
  }
  return 'Exclude the item from "' + leak.campaignName + '" (' + (isStandardShopping(leak) ? 'product group' : 'listing group') +
    '). Between Performance Max and Standard Shopping the higher Ad Rank serves; priority does not decide.';
}

/**
 * input: { rows, note }
 */
function buildReport(input, window, config) {
  var byItem = aggregate(input.rows);
  var keys = Object.keys(byItem).sort();

  var totals = { cost: 0, conversions: 0, conversionValue: 0 };
  keys.forEach(function(k) {
    Object.keys(byItem[k].routes).forEach(function(id) {
      var r = byItem[k].routes[id];
      r.cost = r.costMicros / 1e6;
      totals.cost += r.cost;
      totals.conversions += r.conversions;
      totals.conversionValue += r.conversionValue;
    });
  });

  var mode = config.metric === 'roas' || config.metric === 'cpa' ? config.metric : (totals.conversionValue > 0 ? 'roas' : 'cpa');

  var refused = '';
  if (keys.length === 0) refused = 'no_product_rows';
  else if (totals.conversions < config.minAccountConversions) refused = 'too_few_conversions';

  var tiers = { route_leak: 0, preferred_beaten: 0, unproven_split: 0, comparable_split: 0 };
  var overlapCost = 0;
  var leakCost = 0;
  var estimatedExcess = 0;
  var samePriorityItems = 0;
  var items = [];

  if (!refused) {
    keys.forEach(function(k) {
      var item = byItem[k];
      var routes = Object.keys(item.routes).map(function(id) { return item.routes[id]; });
      if (routes.length < 2) return;
      routes.forEach(function(r) { overlapCost += r.cost; });

      var picked = pickOwner(routes, mode, config);
      var owner = picked.route;
      var itemCost = routes.reduce(function(sum, r) { return sum + r.cost; }, 0);

      var std = routes.filter(function(r) { return isStandardShopping(r) && r.priority !== null; });
      var samePriority = std.some(function(a, i) { return std.some(function(b, j) { return j > i && a.priority === b.priority; }); });
      if (samePriority) samePriorityItems++;

      var tier;
      var itemExcess = 0;
      var out = routes.map(function(r) {
        var verdict;
        var excess = 0;
        var action = '';
        if (owner && r === owner) {
          verdict = 'owner';
        } else if (!owner) {
          verdict = 'unjudged';
        } else if (r.clicks < config.minRouteClicks) {
          verdict = 'thin';
        } else {
          var ownerCpa = routeCpa(owner);
          var noConvLeak = r.conversions === 0 && ownerCpa !== null && r.cost >= ownerCpa;
          var gapLeak = r.conversions > 0 && worseByGap(r, owner, mode, config.leakGapPct);
          if (noConvLeak || gapLeak) {
            verdict = 'leak';
            if (mode === 'roas') {
              var oRoas = routeRoas(owner);
              excess = oRoas > 0 ? r.cost - r.conversionValue / oRoas : r.cost;
            } else {
              excess = ownerCpa !== null ? r.cost - r.conversions * ownerCpa : r.cost;
            }
            excess = Math.max(0, excess);
            action = suggestAction(r, owner);
          } else {
            verdict = 'comparable';
          }
        }
        return {
          campaignId: r.campaignId, campaignName: r.campaignName, channel: r.channel,
          priority: r.priority === null ? null : PRIORITY_NAMES[r.priority] || String(r.priority),
          verdict: verdict, clicks: r.clicks, cost: round2(r.cost), conversions: round2(r.conversions),
          conversionValue: round2(r.conversionValue),
          roas: routeRoas(r) === null ? null : round2(routeRoas(r)),
          cpa: routeCpa(r) === null ? null : round2(routeCpa(r)),
          excess: round2(excess), action: action, _raw: r,
        };
      });

      var leaks = out.filter(function(o) { return o.verdict === 'leak'; });
      var beaten = false;
      if (owner && picked.reason === 'preferred') {
        beaten = routes.some(function(r) {
          return r !== owner && qualifiesAsOwner(r, config) && worseByGap(owner, r, mode, config.leakGapPct);
        });
      }
      if (!owner) tier = 'unproven_split';
      else if (leaks.length) tier = 'route_leak';
      else if (beaten) tier = 'preferred_beaten';
      else tier = 'comparable_split';
      tiers[tier]++;

      leaks.forEach(function(o) { leakCost += o._raw.cost; itemExcess += o.excess; });
      estimatedExcess += itemExcess;

      out.forEach(function(o) { delete o._raw; });
      out.sort(function(a, b) {
        var rank = { owner: 0, leak: 1, comparable: 2, thin: 3, unjudged: 4 };
        return rank[a.verdict] - rank[b.verdict] || b.cost - a.cost || a.campaignId.localeCompare(b.campaignId);
      });

      if (tier === 'comparable_split') return;
      items.push({
        tier: tier,
        itemId: item.itemId,
        title: item.title,
        owner: owner ? owner.campaignName : null,
        ownerReason: picked.reason,
        samePriority: samePriority,
        cost: round2(itemCost),
        estimatedExcess: round2(itemExcess),
        routes: out,
      });
    });
  }

  items.sort(function(a, b) {
    return TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || b.estimatedExcess - a.estimatedExcess || b.cost - a.cost ||
      a.itemId.localeCompare(b.itemId);
  });

  var overlapCount = tiers.route_leak + tiers.preferred_beaten + tiers.unproven_split + tiers.comparable_split;
  var notes = [input.note].filter(function(n) { return n; });
  var summary = {
    productsWithTraffic: keys.length,
    cost: round2(totals.cost),
    conversions: round2(totals.conversions),
    conversionValue: round2(totals.conversionValue),
    metric: mode,
    overlapProducts: overlapCount,
    overlapCost: round2(overlapCost),
    overlapCostSharePct: pct(overlapCost, totals.cost),
    tiers: tiers,
    leakRouteCost: round2(leakCost),
    estimatedExcess: round2(estimatedExcess),
    samePriorityItems: samePriorityItems,
    refused: refused,
    notes: notes,
  };

  var heartbeat = 'Ran ' + window.start + '..' + window.end + '. ' + keys.length + ' products with impressions, cost ' +
    summary.cost + ', ' + summary.conversions + ' conversions. ' +
    (refused ? 'Nothing judged (' + refused + '). ' :
      overlapCount + ' served by 2+ campaigns (' + summary.overlapCostSharePct + '% of spend), judged on ' +
      (mode === 'roas' ? 'ROAS' : 'CPA') + '. Route leak ' + tiers.route_leak + ' (leak-route cost ' + summary.leakRouteCost +
      ', estimated excess ' + summary.estimatedExcess + '), preferred beaten ' + tiers.preferred_beaten +
      ', unproven split ' + tiers.unproven_split + ', comparable ' + tiers.comparable_split + '. ') +
    (notes.length ? 'Notes: ' + notes.join('; ') + '. ' : '') +
    'Read-only: nothing was changed.';

  return { window: window, summary: summary, heartbeat: heartbeat, items: items };
}

function formatRoute(r) {
  return '    ' + r.verdict.toUpperCase() + ' ' + r.campaignName + ' [' + r.channel + (r.priority ? ', ' + r.priority : '') + ']: ' +
    r.clicks + ' clicks, cost ' + r.cost + ', ' + r.conversions + ' conv, value ' + r.conversionValue +
    ', ROAS ' + (r.roas === null ? 'n/a' : r.roas) + ', CPA ' + (r.cpa === null ? 'n/a' : r.cpa) +
    (r.verdict === 'leak' ? ', est. excess ' + r.excess : '');
}

function formatReportLines(report, maxRows) {
  var s = report.summary;
  var lines = ['Shopping product campaign-overlap queue (read-only)', report.heartbeat, ''];
  if (s.refused === 'no_product_rows') {
    lines.push('NOTHING JUDGED: Shopping and Performance Max recorded no product impressions in the window. ' +
      'Check that campaigns ran and that a Merchant Center account is linked.', '');
    return lines;
  }
  if (s.refused === 'too_few_conversions') {
    lines.push('NOTHING JUDGED: only ' + s.conversions + ' conversions in the window, under the ' +
      'minAccountConversions floor. Lengthen lookbackDays or lower the floor knowingly.', '');
    return lines;
  }
  if (s.samePriorityItems) {
    lines.push(s.samePriorityItems + ' products are served by Standard Shopping campaigns set to the same priority; ' +
      'between those, the higher bid decides.', '');
  }
  if (!report.items.length) {
    lines.push('No product overlap needs review this run.');
    return lines;
  }
  report.items.slice(0, maxRows).forEach(function(it) {
    lines.push('[' + it.tier + '] ' + it.itemId + ' "' + it.title + '": cost ' + it.cost +
      (it.owner ? ', owner ' + it.owner + ' (' + it.ownerReason + ')' : ', no owner (' + it.ownerReason + ')') +
      (it.estimatedExcess ? ', est. excess ' + it.estimatedExcess : ''));
    it.routes.forEach(function(r) { lines.push(formatRoute(r)); });
    it.routes.filter(function(r) { return r.action; }).forEach(function(r) { lines.push('    -> ' + r.action); });
  });
  if (report.items.length > maxRows) {
    lines.push('Omitted ' + (report.items.length - maxRows) + ' lower-priority products.');
  }
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, computeWindow: computeWindow, mapRow: mapRow, performanceQuery: performanceQuery,
    channelClause: channelClause, pickOwner: pickOwner, worseByGap: worseByGap, suggestAction: suggestAction,
    buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
