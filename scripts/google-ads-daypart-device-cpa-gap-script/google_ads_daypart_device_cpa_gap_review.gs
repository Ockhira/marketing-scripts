/**
 * Google Ads day-part and device CPA gap review
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * For each enabled Search campaign, compares cost per conversion in each device
 * and each block of hours against the campaign's own cost per conversion over
 * the same window, and lists the slices that sit far from it. The list is a
 * review queue, not an instruction: what you can do about a gap depends on the
 * campaign's bidding strategy, and the report says which case each campaign is.
 *
 * It never edits a bid adjustment, ad schedule or campaign setting. Preview
 * covers every AdsApp call below, but email still sends and the Sheet still
 * writes during a preview if CONFIG.emailAddress or CONFIG.sheetUrl are set,
 * so leave both blank while previewing.
 *
 * Hours follow the account time zone. Heartbeat: every run logs (and, if
 * configured, emails) a summary line, even when nothing qualified.
 */

var CONFIG = {
  windowDays: 28,                  // Length of the comparison window.
  endOffsetDays: 1,                // 1 = window ends yesterday. Raise to your conversion lag to judge on settled data.
  hourBlockSize: 4,                // Hours per block: 1, 2, 3, 4, 6, 8 or 12 (must divide 24).
  minCampaignConversions: 30,      // A campaign needs this many conversions in the window to be judged at all.
  minSliceClicks: 100,             // A slice needs at least this many clicks...
  minSliceCostSharePct: 5,         // ...and at least this share of the campaign's cost.
  weakCpaMultiple: 1.5,            // Slice CPA at or above this multiple of campaign CPA is a weak slice.
  strongCpaMultiple: 0.67,         // Slice CPA at or below this multiple is a strong slice...
  minStrongConversions: 10,        // ...provided it has at least this many conversions.
  maxRowsToLog: 100,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

var MANUAL_STRATEGIES = { MANUAL_CPC: true, MANUAL_CPM: true, MANUAL_CPV: true };
var SMART_STRATEGIES = {
  TARGET_CPA: true, TARGET_ROAS: true, MAXIMIZE_CONVERSIONS: true,
  MAXIMIZE_CONVERSION_VALUE: true, TARGET_SPEND: true,
};

var STRATEGY_NOTES = {
  manual: 'Manual bidding: a bid adjustment on this slice is applied as set, so the gap is directly actionable.',
  smart: 'Smart Bidding: Google states manual hour adjustments are not applied, and a device adjustment moves the target rather than the bid. Treat the gap as a signal, not a lever.',
  other: 'Other bidding strategy: check how adjustments apply under it before acting on the gap.',
};

var FIRST_CHECKS = 'Before acting: confirm the gap holds over a longer window, check the slice is not just a lag-affected recent period, ' +
  'and check whether a landing-page or ad problem on that device explains it. Hours follow the account time zone.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var deviceRows = runSearch(deviceQuery(window)).map(mapRow);
  var hourRows = runSearch(hourQuery(window)).map(mapRow);

  var report = buildReport(deviceRows, hourRows, window, CONFIG);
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

function baseSelect(segment, window) {
  return [
    'SELECT campaign.id, campaign.name, campaign.bidding_strategy_type,', segment + ',',
    'metrics.clicks, metrics.cost_micros, metrics.conversions',
    'FROM campaign',
    "WHERE campaign.advertising_channel_type = 'SEARCH'",
    "AND campaign.status = 'ENABLED'",
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
}

function deviceQuery(window) { return baseSelect('segments.device', window); }
function hourQuery(window) { return baseSelect('segments.hour', window); }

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
  var subject = 'Day-part and device CPA gaps: ' + report.slices.length + ' to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'tier', 'campaign', 'strategy', 'dimension', 'slice', 'clicks', 'cost', 'conversions',
    'sliceCpa', 'campaignCpa', 'cpaMultiple', 'costSharePct', 'excessCost',
  ];
  var body = report.slices.map(function(s) {
    return [
      s.tier, s.campaignName, s.strategyType, s.dimension, s.slice, s.clicks, s.cost, s.conversions,
      s.sliceCpa, s.campaignCpa, s.cpaMultiple, s.costSharePct, s.excessCost,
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
  var s = row.segments || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '',
    strategyType: c.biddingStrategyType || 'UNKNOWN',
    device: s.device === undefined ? null : String(s.device),
    hour: s.hour === undefined ? null : Number(s.hour),
    clicks: Number(m.clicks || 0),
    costMicros: Number(m.costMicros || 0),
    conversions: Number(m.conversions || 0),
  };
}

function strategyMode(type) {
  if (MANUAL_STRATEGIES[type]) return 'manual';
  if (SMART_STRATEGIES[type]) return 'smart';
  return 'other';
}

function round1(value) { return Math.round(value * 10) / 10; }
function round2(value) { return Math.round(value * 100) / 100; }

function hourBlockLabel(hour, size) {
  var start = Math.floor(hour / size) * size;
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  return pad(start) + ':00-' + pad(start + size) + ':00';
}

/** Sum rows into campaigns and, per campaign, into slices keyed by device or hour block. */
function aggregate(rows, sliceKey) {
  var byCampaign = {};
  rows.forEach(function(r) {
    var slice = sliceKey(r);
    if (slice === null) return;
    var c = byCampaign[r.campaignId];
    if (!c) {
      c = byCampaign[r.campaignId] = {
        campaignId: r.campaignId, campaignName: r.campaignName, strategyType: r.strategyType,
        clicks: 0, costMicros: 0, conversions: 0, slices: {},
      };
    }
    var s = c.slices[slice] || (c.slices[slice] = { clicks: 0, costMicros: 0, conversions: 0 });
    s.clicks += r.clicks; s.costMicros += r.costMicros; s.conversions += r.conversions;
    c.clicks += r.clicks; c.costMicros += r.costMicros; c.conversions += r.conversions;
  });
  return byCampaign;
}

function judgeDimension(dimension, byCampaign, config, out, counts) {
  Object.keys(byCampaign).sort().forEach(function(id) {
    var c = byCampaign[id];
    if (c.conversions < config.minCampaignConversions || c.costMicros <= 0) {
      if (dimension === 'device') counts.campaignsTooFewConversions++;
      return;
    }
    if (dimension === 'device') counts.campaignsJudged++;
    var campaignCost = c.costMicros / 1e6;
    var campaignCpa = campaignCost / c.conversions;
    Object.keys(c.slices).sort().forEach(function(name) {
      var s = c.slices[name];
      var cost = s.costMicros / 1e6;
      var share = 100 * s.costMicros / c.costMicros;
      counts.slicesRead++;
      if (s.clicks < config.minSliceClicks || share < config.minSliceCostSharePct) return;
      var tier = null;
      var cpa = s.conversions > 0 ? cost / s.conversions : null;
      if (s.conversions === 0) {
        if (cost >= campaignCpa * config.weakCpaMultiple) tier = 'weak_slice';
      } else if (cpa >= campaignCpa * config.weakCpaMultiple) {
        tier = 'weak_slice';
      } else if (cpa <= campaignCpa * config.strongCpaMultiple && s.conversions >= config.minStrongConversions) {
        tier = 'strong_slice';
      }
      if (!tier) return;
      counts[tier]++;
      var mode = strategyMode(c.strategyType);
      out.push({
        tier: tier,
        campaignId: c.campaignId,
        campaignName: c.campaignName,
        strategyType: c.strategyType,
        strategyMode: mode,
        dimension: dimension,
        slice: name,
        clicks: s.clicks,
        cost: round2(cost),
        conversions: round2(s.conversions),
        sliceCpa: cpa === null ? '' : round2(cpa),
        campaignCpa: round2(campaignCpa),
        cpaMultiple: cpa === null ? '' : round2(cpa / campaignCpa),
        costSharePct: round1(share),
        excessCost: tier === 'weak_slice' ? round2(cost - s.conversions * campaignCpa) : 0,
      });
    });
  });
}

function buildReport(deviceRows, hourRows, window, config) {
  var counts = {
    campaignsJudged: 0, campaignsTooFewConversions: 0, slicesRead: 0, weak_slice: 0, strong_slice: 0,
  };
  var out = [];
  judgeDimension('device', aggregate(deviceRows, function(r) { return r.device; }), config, out, counts);
  judgeDimension('hours', aggregate(hourRows, function(r) {
    return r.hour === null ? null : hourBlockLabel(r.hour, config.hourBlockSize);
  }), config, out, counts);

  var order = { weak_slice: 0, strong_slice: 1 };
  out.sort(function(a, b) {
    return order[a.tier] - order[b.tier] ||
      (a.tier === 'weak_slice' ? b.excessCost - a.excessCost : b.conversions - a.conversions) ||
      a.campaignId.localeCompare(b.campaignId) || a.dimension.localeCompare(b.dimension) || a.slice.localeCompare(b.slice);
  });

  var excess = 0;
  out.forEach(function(s) { if (s.dimension === 'device' && s.tier === 'weak_slice') excess += s.excessCost; });

  var summary = {
    campaignsJudged: counts.campaignsJudged,
    campaignsTooFewConversions: counts.campaignsTooFewConversions,
    slicesRead: counts.slicesRead,
    weakCount: counts.weak_slice,
    strongCount: counts.strong_slice,
    deviceExcessCost: round2(excess),
  };
  var heartbeat = 'Ran ' + window.start + '..' + window.end + '. ' + summary.campaignsJudged + ' Search campaigns judged, ' +
    summary.campaignsTooFewConversions + ' skipped for under ' + config.minCampaignConversions + ' conversions, ' +
    summary.slicesRead + ' slices read, ' + summary.weakCount + ' weak and ' + summary.strongCount +
    ' strong slices to review. Read-only: nothing was changed.';
  return { window: window, summary: summary, heartbeat: heartbeat, slices: out };
}

function formatReportLines(report, maxRows) {
  var lines = ['Day-part and device CPA gap review (read-only)', report.heartbeat, ''];
  if (!report.summary.campaignsJudged) {
    lines.push('No Search campaign had enough conversions in this window to judge. Raise windowDays or lower minCampaignConversions.');
    return lines;
  }
  if (!report.slices.length) {
    lines.push('No device or hour block cleared the thresholds this run.');
    return lines;
  }
  var modes = {};
  report.slices.slice(0, maxRows).forEach(function(s) {
    modes[s.strategyMode] = true;
    var cpa = s.sliceCpa === '' ? 'no conversions' : s.sliceCpa + ' per conversion (' + s.cpaMultiple + 'x campaign)';
    lines.push('[' + s.tier + '] ' + s.campaignName + ' | ' + s.dimension + ' ' + s.slice + ' | ' + s.clicks + ' clicks, cost ' +
      s.cost + ', ' + s.conversions + ' conv, ' + cpa + ', campaign CPA ' + s.campaignCpa + ', ' + s.costSharePct +
      '% of campaign cost' + (s.tier === 'weak_slice' ? ', ' + s.excessCost + ' above campaign CPA' : '') +
      ' [' + s.strategyType + ']');
  });
  if (report.slices.length > maxRows) {
    lines.push('Omitted ' + (report.slices.length - maxRows) + ' lower-priority slices.');
  }
  lines.push('');
  ['manual', 'smart', 'other'].forEach(function(m) { if (modes[m]) lines.push(STRATEGY_NOTES[m]); });
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, computeWindow: computeWindow, mapRow: mapRow, strategyMode: strategyMode,
    hourBlockLabel: hourBlockLabel, deviceQuery: deviceQuery, hourQuery: hourQuery,
    buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
