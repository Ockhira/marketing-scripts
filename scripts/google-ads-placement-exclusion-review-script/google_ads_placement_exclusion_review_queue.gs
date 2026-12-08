/**
 * Google Ads placement exclusion review queue
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Display, Video and Demand Gen campaigns serve on websites, mobile apps and
 * YouTube channels the operator never chose. The "Where ads showed" report
 * lists them, but it has to be opened per campaign, sorted by hand and
 * compared with each campaign's own cost per conversion before anyone can
 * decide what to exclude.
 *
 * This script reads group_placement_view for enabled Display, Video and
 * Demand Gen campaigns, judges each placement against its own campaign's CPA,
 * drops placements that are already excluded (account or campaign level), and
 * lists the ones worth excluding, highest wasted cost first:
 *   - no_conversions: spent at least noConversionCpaMultiple x the campaign
 *     CPA (and at least minPlacementCost) without a conversion.
 *   - high_cpa: converted, but at highCpaMultiple x the campaign CPA or worse.
 *     Wasted cost is the spend above what the campaign CPA would have bought.
 *   - no_baseline: the campaign has fewer than minCampaignConversions, so
 *     there is no CPA to judge against; spend without a conversion is listed
 *     below the judged tiers.
 * Campaigns on awareness bidding (CPM, CPV) are counted but not judged, since
 * conversions are not their goal. Google-owned placements cannot be excluded
 * as placements and are counted separately.
 *
 * A placement listed in two or more campaigns is marked for the account-level
 * exclusion list. A placement that is listed in one campaign but converts at
 * or under CPA in another is marked for a campaign-level exclusion only.
 *
 * Performance Max is not read: its placement view returns impressions only.
 *
 * Preview covers every AdsApp call below, but email still sends and the Sheet
 * still writes during a preview if CONFIG.emailAddress or CONFIG.sheetUrl are
 * set, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing qualified.
 */

var CONFIG = {
  windowDays: 30,
  endOffsetDays: 3,                // Window ends 3 days ago so recent conversions have time to report.
  channelTypes: ['DISPLAY', 'VIDEO', 'DEMAND_GEN'],
  minPlacementCost: 20,            // In account currency. Placements below this are never listed.
  minCampaignConversions: 5,       // A campaign needs this many conversions in the window to have a CPA baseline.
  noConversionCpaMultiple: 1.5,    // Zero-conversion placement listed once it spends this many campaign CPAs.
  highCpaMultiple: 2,              // Converting placement listed when its CPA is this many times the campaign CPA.
  awarenessBidding: ['TARGET_CPM', 'MANUAL_CPM', 'MANUAL_CPV', 'TARGET_CPV'],
  maxRowsToLog: 100,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

var FIRST_CHECKS = 'Before excluding: open each placement (the site, the app listing or the YouTube channel) and confirm it is not ' +
  'a partner, a publisher you placed on purpose or a remarketing source you rely on. A no_conversions row on a campaign optimised ' +
  'for a micro-conversion means less than the same row on a purchase campaign. Exclude rows marked account_list on the account-level ' +
  'list; exclude rows marked converts_elsewhere in this campaign only. Shared exclusion lists are not read, so a placement already on ' +
  'one can still appear here. This report changes nothing.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var placementRows = runSearch(placementQuery(window, CONFIG)).map(mapPlacementRow);
  var campaignRows = runSearch(campaignQuery(window, CONFIG)).map(mapCampaignRow);
  var exclusions = { rows: [], notes: [] };
  try {
    exclusions.rows = exclusions.rows.concat(runSearch(accountExclusionQuery()).map(mapExclusionRow));
  } catch (e) {
    exclusions.notes.push('Account-level exclusions could not be read (' + e + ').');
  }
  try {
    exclusions.rows = exclusions.rows.concat(runSearch(campaignExclusionQuery()).map(mapExclusionRow));
  } catch (e) {
    exclusions.notes.push('Campaign-level exclusions could not be read (' + e + ').');
  }

  var report = buildReport(placementRows, campaignRows, exclusions, window, CONFIG);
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

function channelList(config) {
  return config.channelTypes.map(function(t) { return "'" + t + "'"; }).join(', ');
}

function placementQuery(window, config) {
  return [
    'SELECT campaign.id, campaign.name, group_placement_view.placement, group_placement_view.placement_type,',
    'group_placement_view.display_name, group_placement_view.target_url,',
    'metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value',
    'FROM group_placement_view',
    "WHERE campaign.status = 'ENABLED'",
    'AND campaign.advertising_channel_type IN (' + channelList(config) + ')',
    'AND metrics.cost_micros > 0',
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
}

function campaignQuery(window, config) {
  return [
    'SELECT campaign.id, campaign.name, campaign.advertising_channel_type, campaign.bidding_strategy_type,',
    'metrics.cost_micros, metrics.conversions, metrics.conversions_value',
    'FROM campaign',
    "WHERE campaign.status = 'ENABLED'",
    'AND campaign.advertising_channel_type IN (' + channelList(config) + ')',
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
}

function accountExclusionQuery() {
  return [
    'SELECT customer_negative_criterion.type, customer_negative_criterion.placement.url,',
    'customer_negative_criterion.mobile_application.app_id, customer_negative_criterion.youtube_channel.channel_id,',
    'customer_negative_criterion.youtube_video.video_id',
    'FROM customer_negative_criterion',
    "WHERE customer_negative_criterion.type IN ('PLACEMENT', 'MOBILE_APPLICATION', 'YOUTUBE_CHANNEL', 'YOUTUBE_VIDEO')",
  ].join(' ');
}

function campaignExclusionQuery() {
  return [
    'SELECT campaign.id, campaign_criterion.type, campaign_criterion.placement.url,',
    'campaign_criterion.mobile_application.app_id, campaign_criterion.youtube_channel.channel_id,',
    'campaign_criterion.youtube_video.video_id',
    'FROM campaign_criterion',
    'WHERE campaign_criterion.negative = TRUE',
    "AND campaign_criterion.type IN ('PLACEMENT', 'MOBILE_APPLICATION', 'YOUTUBE_CHANNEL', 'YOUTUBE_VIDEO')",
    "AND campaign.status = 'ENABLED'",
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
  var subject = 'Placement exclusions: ' + report.summary.listed + ' to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'tier', 'wastedCost', 'campaign', 'placementType', 'placement', 'displayName', 'targetUrl', 'cost', 'clicks',
    'impressions', 'conversions', 'placementCpa', 'campaignCpa', 'listedInCampaigns', 'scope', 'suggestedAction',
  ];
  var body = report.rows.map(function(r) {
    return [
      r.tier, r.wastedCost, r.campaign, r.placementType, r.placement, r.displayName, r.targetUrl, r.cost, r.clicks,
      r.impressions, r.conversions, r.placementCpa, r.campaignCpa, r.listedInCampaigns, r.scope, r.suggestedAction,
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

function mapPlacementRow(row) {
  var c = row.campaign || {};
  var v = row.groupPlacementView || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '', placement: String(v.placement || ''),
    placementType: String(v.placementType || 'UNSPECIFIED'), displayName: String(v.displayName || ''),
    targetUrl: String(v.targetUrl || ''), impressions: Number(m.impressions || 0), clicks: Number(m.clicks || 0),
    costMicros: Number(m.costMicros || 0), conversions: Number(m.conversions || 0), conversionsValue: Number(m.conversionsValue || 0),
  };
}

function mapCampaignRow(row) {
  var c = row.campaign || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '', channelType: String(c.advertisingChannelType || ''),
    biddingStrategyType: String(c.biddingStrategyType || ''), costMicros: Number(m.costMicros || 0),
    conversions: Number(m.conversions || 0), conversionsValue: Number(m.conversionsValue || 0),
  };
}

/** Maps a customer_negative_criterion or campaign_criterion row to { scope, campaignId, key }. */
function mapExclusionRow(row) {
  var crit = row.customerNegativeCriterion || row.campaignCriterion || {};
  var campaignId = row.campaignCriterion ? String((row.campaign || {}).id) : '';
  var type = String(crit.type || '');
  var raw = '';
  if (type === 'PLACEMENT') raw = (crit.placement || {}).url;
  if (type === 'MOBILE_APPLICATION') raw = (crit.mobileApplication || {}).appId;
  if (type === 'YOUTUBE_CHANNEL') raw = (crit.youtubeChannel || {}).channelId;
  if (type === 'YOUTUBE_VIDEO') raw = (crit.youtubeVideo || {}).videoId;
  return { scope: campaignId ? 'campaign' : 'account', campaignId: campaignId, key: placementKey(type, raw || '') };
}

var CRITERION_FOR_PLACEMENT = {
  WEBSITE: 'PLACEMENT', MOBILE_APPLICATION: 'MOBILE_APPLICATION', YOUTUBE_CHANNEL: 'YOUTUBE_CHANNEL', YOUTUBE_VIDEO: 'YOUTUBE_VIDEO',
};

/**
 * One key per excludable thing. Websites: lower-case host without scheme or www.
 * Apps: the store-prefixed app ID, with the report's "mobileapp::" prefix removed.
 * YouTube: the channel or video ID as given (IDs are case-sensitive).
 */
function placementKey(criterionType, raw) {
  var s = String(raw || '').trim();
  if (criterionType === 'PLACEMENT') {
    s = s.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
    return 'PLACEMENT:' + s;
  }
  if (criterionType === 'MOBILE_APPLICATION') return 'MOBILE_APPLICATION:' + s.replace(/^mobileapp::/, '');
  return criterionType + ':' + s;
}

function round2(value) { return Math.round(value * 100) / 100; }
function round1(value) { return Math.round(value * 10) / 10; }

function buildReport(placementRows, campaignRows, exclusions, window, config) {
  var campaigns = {};
  campaignRows.forEach(function(r) {
    var c = campaigns[r.campaignId] || (campaigns[r.campaignId] = {
      id: r.campaignId, name: r.campaignName, channelType: r.channelType, bidding: r.biddingStrategyType,
      costMicros: 0, conversions: 0,
    });
    c.costMicros += r.costMicros;
    c.conversions += r.conversions;
  });
  Object.keys(campaigns).forEach(function(id) {
    var c = campaigns[id];
    c.cost = round2(c.costMicros / 1e6);
    c.awareness = config.awarenessBidding.indexOf(c.bidding) !== -1;
    c.cpa = c.conversions >= config.minCampaignConversions && c.conversions > 0 ? c.cost / c.conversions : null;
  });

  var accountExcluded = {};
  var campaignExcluded = {};
  (exclusions.rows || []).forEach(function(x) {
    if (x.scope === 'account') accountExcluded[x.key] = true;
    else campaignExcluded[x.campaignId + '|' + x.key] = true;
  });

  // Sum repeated rows per (campaign, placement type, placement).
  var grouped = {};
  var summary = {
    campaignsRead: Object.keys(campaigns).length, placementsRead: 0, listed: 0, noConversions: 0, highCpa: 0, noBaseline: 0,
    wastedCost: 0, judgedCost: 0, appCost: 0, appSharePct: null,
    excludedCount: 0, excludedCost: 0, googleOwnedCount: 0, googleOwnedCost: 0, unidentifiedCost: 0,
    awarenessCampaigns: 0, awarenessCost: 0, orphanRows: 0,
  };
  placementRows.forEach(function(r) {
    if (!campaigns[r.campaignId]) { summary.orphanRows++; return; }
    if (!r.placement) { summary.unidentifiedCost = round2(summary.unidentifiedCost + r.costMicros / 1e6); return; }
    var k = r.campaignId + '|' + r.placementType + '|' + r.placement;
    var p = grouped[k] || (grouped[k] = {
      campaignId: r.campaignId, campaignName: r.campaignName, placement: r.placement, placementType: r.placementType,
      displayName: r.displayName, targetUrl: r.targetUrl, impressions: 0, clicks: 0, costMicros: 0, conversions: 0,
    });
    p.impressions += r.impressions;
    p.clicks += r.clicks;
    p.costMicros += r.costMicros;
    p.conversions += r.conversions;
    if (r.displayName) p.displayName = r.displayName;
    if (r.targetUrl) p.targetUrl = r.targetUrl;
  });

  var placements = Object.keys(grouped).map(function(k) {
    var p = grouped[k];
    p.cost = round2(p.costMicros / 1e6);
    p.conversions = round2(p.conversions);
    var crit = CRITERION_FOR_PLACEMENT[p.placementType];
    p.key = crit ? placementKey(crit, p.placement) : '';
    return p;
  });
  summary.placementsRead = placements.length;

  Object.keys(campaigns).forEach(function(id) {
    if (campaigns[id].awareness) { summary.awarenessCampaigns++; summary.awarenessCost = round2(summary.awarenessCost + campaigns[id].cost); }
  });

  // Placements that convert at or under their campaign's CPA: never suggest an account-level exclusion for these.
  var convertsWell = {};
  placements.forEach(function(p) {
    var c = campaigns[p.campaignId];
    if (!p.key || c.awareness || c.cpa === null || p.conversions <= 0) return;
    if (p.cost / p.conversions <= c.cpa) {
      (convertsWell[p.key] || (convertsWell[p.key] = [])).push(c.name);
    }
  });

  var candidates = [];
  placements.forEach(function(p) {
    var c = campaigns[p.campaignId];
    if (c.awareness) return;
    summary.judgedCost = round2(summary.judgedCost + p.cost);
    if (p.placementType === 'MOBILE_APPLICATION') summary.appCost = round2(summary.appCost + p.cost);
    if (!p.key) {
      if (p.placementType === 'GOOGLE_PRODUCTS') {
        summary.googleOwnedCount++;
        summary.googleOwnedCost = round2(summary.googleOwnedCost + p.cost);
      }
      return;
    }
    if (accountExcluded[p.key] || campaignExcluded[p.campaignId + '|' + p.key]) {
      summary.excludedCount++;
      summary.excludedCost = round2(summary.excludedCost + p.cost);
      return;
    }
    if (p.cost < config.minPlacementCost) return;

    var tier = null;
    var wasted = 0;
    var placementCpa = p.conversions > 0 ? round2(p.cost / p.conversions) : null;
    if (c.cpa === null) {
      if (p.conversions === 0) { tier = 'no_baseline'; wasted = p.cost; }
    } else if (p.conversions === 0) {
      if (p.cost >= config.noConversionCpaMultiple * c.cpa) { tier = 'no_conversions'; wasted = p.cost; }
    } else if (p.cost / p.conversions >= config.highCpaMultiple * c.cpa) {
      tier = 'high_cpa';
      wasted = p.cost - p.conversions * c.cpa;
    }
    if (!tier) return;
    candidates.push({
      tier: tier, wastedCost: round2(wasted), campaignId: p.campaignId, campaign: c.name, placementType: p.placementType,
      placement: p.placement, key: p.key, displayName: p.displayName, targetUrl: p.targetUrl, cost: p.cost, clicks: p.clicks,
      impressions: p.impressions, conversions: p.conversions, placementCpa: placementCpa,
      campaignCpa: c.cpa === null ? null : round2(c.cpa),
    });
  });

  // Cross-campaign view: the same placement listed in 2+ campaigns belongs on the account-level list,
  // unless it converts well somewhere.
  var listedIn = {};
  candidates.forEach(function(r) { (listedIn[r.key] || (listedIn[r.key] = [])).push(r); });
  candidates.forEach(function(r) {
    r.listedInCampaigns = listedIn[r.key].length;
    var good = (convertsWell[r.key] || []).filter(function(name) { return name !== r.campaign; });
    if (good.length) {
      r.scope = 'converts_elsewhere';
      r.suggestedAction = 'Converts at or under CPA in ' + good.join(', ') + ': exclude in this campaign only';
    } else if (r.listedInCampaigns >= 2) {
      r.scope = 'account_list';
      r.suggestedAction = 'Listed in ' + r.listedInCampaigns + ' campaigns: add to the account-level exclusion list';
    } else {
      r.scope = 'campaign';
      r.suggestedAction = r.tier === 'no_baseline'
        ? 'Campaign has under ' + config.minCampaignConversions + ' conversions: judge against its own goal before excluding'
        : 'Exclude in this campaign, or on the account list if it never fits the brand';
    }
    if (r.placementType === 'MOBILE_APPLICATION' && r.scope !== 'converts_elsewhere') {
      r.suggestedAction += '; if many apps appear, review app category exclusions too';
    }
    summary.listed++;
    summary.wastedCost = round2(summary.wastedCost + r.wastedCost);
    if (r.tier === 'no_conversions') summary.noConversions++;
    if (r.tier === 'high_cpa') summary.highCpa++;
    if (r.tier === 'no_baseline') summary.noBaseline++;
  });

  var tierOrder = { no_conversions: 0, high_cpa: 0, no_baseline: 1 };
  candidates.sort(function(a, b) {
    return (tierOrder[a.tier] - tierOrder[b.tier]) || (b.wastedCost - a.wastedCost) ||
      (a.campaignId < b.campaignId ? -1 : a.campaignId > b.campaignId ? 1 : 0) || (a.placement < b.placement ? -1 : 1);
  });
  summary.appSharePct = summary.judgedCost > 0 ? round1(100 * summary.appCost / summary.judgedCost) : null;

  var heartbeat = 'Ran ' + window.start + '..' + window.end + '. ' + summary.campaignsRead + ' Display/Video/Demand Gen campaigns read (' +
    summary.awarenessCampaigns + ' on awareness bidding, not judged), ' + summary.placementsRead + ' placements with spend, ' +
    summary.listed + ' listed for exclusion review (' + summary.noConversions + ' no conversions, ' + summary.highCpa + ' high CPA, ' +
    summary.noBaseline + ' without a campaign baseline), wasted cost ' + summary.wastedCost + '. Read-only: nothing was changed.';

  return {
    window: window, summary: summary, heartbeat: heartbeat, rows: candidates,
    notes: (exclusions.notes || []).slice(), firstChecks: FIRST_CHECKS,
  };
}

function formatReportLines(report, maxRows) {
  var s = report.summary;
  var lines = [report.heartbeat];
  report.notes.forEach(function(n) { lines.push('Note: ' + n); });
  lines.push('Already excluded and skipped: ' + s.excludedCount + ' (cost ' + s.excludedCost + '). Google-owned placements, not excludable: ' +
    s.googleOwnedCount + ' (cost ' + s.googleOwnedCost + '). Spend with no placement detail: ' + s.unidentifiedCost +
    '. Mobile apps: ' + (s.appSharePct === null ? 'n/a' : s.appSharePct + '%') + ' of judged placement spend.' +
    (s.orphanRows ? ' ' + s.orphanRows + ' placement rows had no matching campaign row and were skipped.' : ''));
  lines.push('');
  report.rows.slice(0, maxRows).forEach(function(r) {
    lines.push('[' + r.tier + '] wasted ' + r.wastedCost + ' | ' + r.campaign + ' | ' + r.placementType.toLowerCase() + ' ' +
      (r.displayName && r.displayName !== r.placement ? '"' + r.displayName + '" (' + r.placement + ')' : r.placement) +
      ' | cost ' + r.cost + ', ' + r.clicks + ' clicks, ' + r.conversions + ' conv' +
      (r.placementCpa !== null ? ', CPA ' + r.placementCpa : '') +
      (r.campaignCpa !== null ? ' vs campaign CPA ' + r.campaignCpa : ' (campaign has no CPA baseline)') +
      ' | ' + r.scope + ' | ' + r.suggestedAction);
  });
  if (report.rows.length > maxRows) lines.push('... ' + (report.rows.length - maxRows) + ' more rows (see the Sheet).');
  if (!report.rows.length) lines.push('No placement met the listing rules this run.');
  lines.push('');
  lines.push(report.firstChecks);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    CONFIG: CONFIG, computeWindow: computeWindow, mapPlacementRow: mapPlacementRow, mapCampaignRow: mapCampaignRow,
    mapExclusionRow: mapExclusionRow, placementKey: placementKey, buildReport: buildReport, formatReportLines: formatReportLines,
    placementQuery: placementQuery, campaignQuery: campaignQuery, accountExclusionQuery: accountExclusionQuery,
    campaignExclusionQuery: campaignExclusionQuery,
  };
}
