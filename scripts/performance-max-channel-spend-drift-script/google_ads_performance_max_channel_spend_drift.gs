/**
 * Google Ads Performance Max channel spend drift review
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * For every enabled Performance Max campaign it reads cost, conversions and
 * conversion value split by segments.ad_network_type (channel-level reporting,
 * Google Ads API v23 and later) for two windows: a recent window and a longer
 * baseline window immediately before it. It then reports, per campaign, which
 * channels gained or lost share of spend and whether each channel's share of
 * results kept pace with its share of spend.
 *
 * It never edits a campaign, an asset group, a budget, a bid or a channel
 * setting. Preview covers every AdsApp call below, but email still sends and
 * the Sheet still writes during a preview if CONFIG.emailAddress or
 * CONFIG.sheetUrl are set, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when no campaign drifted, so a silent schedule means something broke.
 */

var CONFIG = {
  apiVersion: 'v23',               // Channel-level PMax reporting needs v23 or later.
  currentWindowDays: 7,            // Recent window length.
  baselineWindowDays: 28,          // Baseline window, immediately before the recent window.
  endOffsetDays: 1,                // 1 = recent window ends yesterday. Raise to your conversion lag to judge results on settled data.
  shareShiftThresholdPts: 10,      // A channel's spend share must move at least this many percentage points to be reported.
  resultsGapThresholdPts: 10,      // Spend share minus results share at or above this = results did not keep pace.
  minCampaignSpendCurrent: 100,    // Account currency. Below this in the recent window, the campaign is insufficient_data.
  minCampaignSpendBaseline: 200,   // Account currency. Below this in the baseline window, the campaign is insufficient_data.
  maxUnsplitShare: 0.5,            // If more than this share of recent spend comes back unsplit (MIXED etc.), channel data is treated as unavailable.
  unsplitNetworkTypes: ['MIXED', 'UNKNOWN', 'UNSPECIFIED'],
  maxRowsToLog: 100,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var windows = computeWindows(todayYmd, CONFIG);

  var currentRows = fetchChannelRows(windows.current, CONFIG.apiVersion).map(mapSearchRowToFlat);
  var baselineRows = fetchChannelRows(windows.baseline, CONFIG.apiVersion).map(mapSearchRowToFlat);

  var report = buildReport(currentRows, baselineRows, windows, CONFIG);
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

function fetchChannelRows(window, apiVersion) {
  var query = [
    'SELECT',
    '  campaign.id,',
    '  campaign.name,',
    '  segments.ad_network_type,',
    '  metrics.cost_micros,',
    '  metrics.conversions,',
    '  metrics.conversions_value',
    'FROM campaign',
    "WHERE campaign.advertising_channel_type = 'PERFORMANCE_MAX'",
    "AND campaign.status = 'ENABLED'",
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');

  var rows = [];
  var iterator = AdsApp.search(query, { apiVersion: apiVersion });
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
  var subject = 'PMax channel drift: ' + report.summary.reviewCampaignCount +
    ' to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'campaignTier', 'campaignId', 'campaignName', 'channel', 'channelTier',
    'baselineSpendSharePct', 'currentSpendSharePct', 'shiftPts',
    'currentResultSharePct', 'resultGapPts', 'resultMetric', 'currentSpend',
  ];
  var body = [];
  report.campaigns.forEach(function(c) {
    if (!c.channels.length) {
      body.push([c.tier, c.campaignId, c.campaignName, '', '', '', '', '', '', '', c.resultMetric || '', c.currentSpend]);
      return;
    }
    c.channels.forEach(function(ch) {
      body.push([
        c.tier, c.campaignId, c.campaignName, ch.channel, ch.tier,
        ch.baselineSpendSharePct, ch.currentSpendSharePct, ch.shiftPts,
        ch.currentResultSharePct, ch.resultGapPts, c.resultMetric, ch.currentSpend,
      ]);
    });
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

/**
 * Recent window ends endOffsetDays before today and runs currentWindowDays.
 * Baseline window ends the day before the recent window starts.
 */
function computeWindows(todayYmd, config) {
  var currentEnd = addDaysYmd(todayYmd, -config.endOffsetDays);
  var currentStart = addDaysYmd(currentEnd, -(config.currentWindowDays - 1));
  var baselineEnd = addDaysYmd(currentStart, -1);
  var baselineStart = addDaysYmd(baselineEnd, -(config.baselineWindowDays - 1));
  return {
    current: { start: currentStart, end: currentEnd },
    baseline: { start: baselineStart, end: baselineEnd },
  };
}

/** Flatten one AdsApp.search() row (nested, camelCase, int64 as strings). */
function mapSearchRowToFlat(row) {
  var campaign = row.campaign || {};
  var segments = row.segments || {};
  var metrics = row.metrics || {};
  return {
    campaignId: String(campaign.id),
    campaignName: campaign.name,
    channel: segments.adNetworkType || 'UNSPECIFIED',
    costMicros: Number(metrics.costMicros || 0),
    conversions: Number(metrics.conversions || 0),
    conversionsValue: Number(metrics.conversionsValue || 0),
  };
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

/** Sum rows into { campaignId: { name, channels: { CHANNEL: {cost, conv, value} } } }. */
function aggregate(rows) {
  var byCampaign = {};
  rows.forEach(function(r) {
    if (!byCampaign[r.campaignId]) {
      byCampaign[r.campaignId] = { campaignName: r.campaignName, channels: {} };
    }
    var c = byCampaign[r.campaignId];
    if (!c.channels[r.channel]) {
      c.channels[r.channel] = { costMicros: 0, conversions: 0, conversionsValue: 0 };
    }
    c.channels[r.channel].costMicros += r.costMicros;
    c.channels[r.channel].conversions += r.conversions;
    c.channels[r.channel].conversionsValue += r.conversionsValue;
  });
  return byCampaign;
}

function totals(channels) {
  var t = { costMicros: 0, conversions: 0, conversionsValue: 0 };
  Object.keys(channels).forEach(function(k) {
    t.costMicros += channels[k].costMicros;
    t.conversions += channels[k].conversions;
    t.conversionsValue += channels[k].conversionsValue;
  });
  return t;
}

function classifyCampaign(campaignId, current, baseline, config) {
  var curChannels = current ? current.channels : {};
  var baseChannels = baseline ? baseline.channels : {};
  var name = (current && current.campaignName) || (baseline && baseline.campaignName);
  var curTotals = totals(curChannels);
  var baseTotals = totals(baseChannels);
  var currentSpend = round1(curTotals.costMicros / 1e6);
  var baselineSpend = round1(baseTotals.costMicros / 1e6);

  var result = {
    campaignId: campaignId,
    campaignName: name,
    tier: 'stable',
    currentSpend: currentSpend,
    baselineSpend: baselineSpend,
    resultMetric: null,
    unsplitSharePct: 0,
    channels: [],
    note: '',
  };

  var unsplitCost = 0;
  config.unsplitNetworkTypes.forEach(function(t) {
    if (curChannels[t]) unsplitCost += curChannels[t].costMicros;
  });
  result.unsplitSharePct = curTotals.costMicros > 0 ? round1(100 * unsplitCost / curTotals.costMicros) : 0;

  if (curTotals.costMicros > 0 && unsplitCost / curTotals.costMicros > config.maxUnsplitShare) {
    result.tier = 'channel_split_unavailable';
    result.note = 'Most recent spend came back as an unsplit network type. Check that the script runs on API ' +
      config.apiVersion + ' or later; channel data only exists from 2025-06-01.';
    return result;
  }

  if (currentSpend < config.minCampaignSpendCurrent || baselineSpend < config.minCampaignSpendBaseline) {
    result.tier = 'insufficient_data';
    result.note = 'Spend below the configured floor in one of the windows.';
    return result;
  }

  // Results share uses conversion value when the campaign reports any in the
  // recent window, otherwise conversions.
  var useValue = curTotals.conversionsValue > 0;
  result.resultMetric = useValue ? 'conversion_value' : 'conversions';
  var curResultTotal = useValue ? curTotals.conversionsValue : curTotals.conversions;

  var channelNames = {};
  Object.keys(curChannels).concat(Object.keys(baseChannels)).forEach(function(k) {
    if (config.unsplitNetworkTypes.indexOf(k) === -1) channelNames[k] = true;
  });

  var rank = { review_shift: 0, shift_with_results: 1, share_fell: 2, stable: 3 };
  var worst = 'stable';

  Object.keys(channelNames).sort().forEach(function(ch) {
    var cur = curChannels[ch] || { costMicros: 0, conversions: 0, conversionsValue: 0 };
    var base = baseChannels[ch] || { costMicros: 0, conversions: 0, conversionsValue: 0 };
    var curShare = 100 * cur.costMicros / curTotals.costMicros;
    var baseShare = 100 * base.costMicros / baseTotals.costMicros;
    var shift = curShare - baseShare;
    var curResult = useValue ? cur.conversionsValue : cur.conversions;
    var resultShare = curResultTotal > 0 ? 100 * curResult / curResultTotal : 0;
    var gap = curShare - resultShare;

    var tier;
    if (shift >= config.shareShiftThresholdPts) {
      tier = gap >= config.resultsGapThresholdPts ? 'review_shift' : 'shift_with_results';
    } else if (shift <= -config.shareShiftThresholdPts) {
      tier = 'share_fell';
    } else {
      tier = 'stable';
    }
    if (rank[tier] < rank[worst]) worst = tier;

    result.channels.push({
      channel: ch,
      tier: tier,
      baselineSpendSharePct: round1(baseShare),
      currentSpendSharePct: round1(curShare),
      shiftPts: round1(shift),
      currentResultSharePct: round1(resultShare),
      resultGapPts: round1(gap),
      currentSpend: round1(cur.costMicros / 1e6),
    });
  });

  result.channels.sort(function(a, b) {
    return rank[a.tier] - rank[b.tier] || Math.abs(b.shiftPts) - Math.abs(a.shiftPts) ||
      a.channel.localeCompare(b.channel);
  });
  result.tier = worst;
  if (curResultTotal <= 0) {
    result.note = 'No conversions in the recent window; results shares are 0 and every gained share reads as review_shift.';
  }
  return result;
}

function buildReport(currentRows, baselineRows, windows, config) {
  var cur = aggregate(currentRows);
  var base = aggregate(baselineRows);
  var ids = {};
  Object.keys(cur).concat(Object.keys(base)).forEach(function(id) { ids[id] = true; });

  var campaigns = Object.keys(ids).map(function(id) {
    return classifyCampaign(id, cur[id], base[id], config);
  });

  var order = {
    review_shift: 0, channel_split_unavailable: 1, shift_with_results: 2,
    share_fell: 3, insufficient_data: 4, stable: 5,
  };
  campaigns.sort(function(a, b) {
    return order[a.tier] - order[b.tier] || b.currentSpend - a.currentSpend ||
      a.campaignName.localeCompare(b.campaignName);
  });

  function count(tier) {
    return campaigns.filter(function(c) { return c.tier === tier; }).length;
  }

  var summary = {
    campaignsScanned: campaigns.length,
    reviewCampaignCount: count('review_shift'),
    shiftWithResultsCount: count('shift_with_results'),
    shareFellCount: count('share_fell'),
    stableCount: count('stable'),
    insufficientDataCount: count('insufficient_data'),
    channelSplitUnavailableCount: count('channel_split_unavailable'),
  };

  var heartbeat = 'Ran ' + windows.current.start + '..' + windows.current.end +
    ' vs ' + windows.baseline.start + '..' + windows.baseline.end + '. ' +
    summary.campaignsScanned + ' Performance Max campaigns scanned, ' +
    summary.reviewCampaignCount + ' to review, ' +
    summary.channelSplitUnavailableCount + ' without channel data. Read-only: nothing was changed.';

  return { windows: windows, summary: summary, heartbeat: heartbeat, campaigns: campaigns };
}

function formatReportLines(report, maxCampaigns) {
  var lines = ['Performance Max channel spend drift review (read-only)', report.heartbeat, ''];
  if (!report.summary.campaignsScanned) {
    lines.push('No enabled Performance Max campaigns returned data in either window.');
    return lines;
  }
  report.campaigns.slice(0, maxCampaigns).forEach(function(c) {
    lines.push('[' + c.tier + '] ' + c.campaignName + ' (spend ' + c.baselineSpend + ' baseline, ' +
      c.currentSpend + ' recent' + (c.resultMetric ? ', results = ' + c.resultMetric : '') + ')');
    if (c.note) lines.push('    ' + c.note);
    c.channels.forEach(function(ch) {
      if (ch.tier === 'stable') return;
      lines.push('    ' + ch.channel + ': ' + ch.baselineSpendSharePct + '% -> ' + ch.currentSpendSharePct +
        '% of spend (' + (ch.shiftPts > 0 ? '+' : '') + ch.shiftPts + ' pts), ' +
        ch.currentResultSharePct + '% of results [' + ch.tier + ']');
    });
  });
  if (report.campaigns.length > maxCampaigns) {
    lines.push('Omitted ' + (report.campaigns.length - maxCampaigns) + ' lower-priority campaigns.');
  }
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd,
    computeWindows: computeWindows,
    mapSearchRowToFlat: mapSearchRowToFlat,
    classifyCampaign: classifyCampaign,
    buildReport: buildReport,
    formatReportLines: formatReportLines,
    CONFIG: CONFIG,
  };
}
