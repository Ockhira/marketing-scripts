/**
 * Google Ads RSA low-rated asset replacement queue
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Google rates each headline and description in a responsive search ad as
 * Low, Good or Best once it has enough impressions. The rating is relative:
 * an asset is compared with the other assets of the same type. Google's
 * guidance for a Low asset is that replacing it could help the ad.
 *
 * The UI shows these ratings one ad at a time. This script lists every
 * enabled Low headline and description across enabled Search ads, ranked by
 * how much of the ad's spend went through impressions that showed it, and
 * flags the cases that change what the operator should do first:
 *   - pinned_low_sole: a Low asset pinned alone to a position shows whenever
 *     that position is filled, so rotation cannot route around it.
 *   - pinned_low: a Low asset pinned to a position it shares with others.
 *   - low_add_first: removing the asset would leave the ad below 3
 *     headlines or 2 descriptions, so write the replacement first.
 *   - low: replace when convenient, highest exposed cost first.
 *
 * The Google Ads API returns only impressions per RSA asset (no clicks or
 * conversions), so the script ranks by the ad's own cost multiplied by the
 * share of the ad's impressions that showed the asset.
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
  endOffsetDays: 1,              // Window ends yesterday.
  minAdImpressions: 1000,        // An ad needs this many impressions in the window before its Low assets are listed.
  minLabelCoveragePct: 20,       // Below this share of rated assets in judged ads, print the label-coverage warning.
  maxRowsToLog: 100,
  emailAddress: '',              // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                  // Leave blank to skip Sheets output. Writes live even during Preview.
};

var FIRST_CHECKS = 'Before acting: a Low rating is relative to the other assets of the same type in the same ad, not a verdict on the ' +
  'message, so read the Best assets listed next to it and write the replacement in a different direction rather than a reworded copy. ' +
  'Add the replacement before removing the Low asset, and change only a few assets per ad at a time so the ratings that come back ' +
  'are readable. A pinned Low asset needs a decision on the pin first. This report changes nothing.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var window = computeWindow(todayYmd, CONFIG);

  var assetRows = runSearch(assetQuery(window)).map(mapAssetRow);
  var adRows = runSearch(adQuery(window)).map(mapAdRow);

  var report = buildReport(assetRows, adRows, window, CONFIG);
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

function assetQuery(window) {
  return [
    'SELECT campaign.id, campaign.name, ad_group.id, ad_group.name, ad_group_ad.ad.id,',
    'ad_group_ad_asset_view.field_type, ad_group_ad_asset_view.performance_label,',
    'ad_group_ad_asset_view.pinned_field, ad_group_ad_asset_view.enabled,',
    'asset.id, asset.text_asset.text, metrics.impressions',
    'FROM ad_group_ad_asset_view',
    "WHERE ad_group_ad.ad.type = 'RESPONSIVE_SEARCH_AD'",
    "AND campaign.advertising_channel_type = 'SEARCH'",
    "AND campaign.status = 'ENABLED'",
    "AND ad_group.status = 'ENABLED'",
    "AND ad_group_ad.status = 'ENABLED'",
    "AND ad_group_ad_asset_view.field_type IN ('HEADLINE', 'DESCRIPTION')",
    "AND segments.date BETWEEN '" + window.start + "' AND '" + window.end + "'",
  ].join(' ');
}

function adQuery(window) {
  return [
    'SELECT campaign.id, ad_group.id, ad_group_ad.ad.id, ad_group_ad.ad_strength,',
    'metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions',
    'FROM ad_group_ad',
    "WHERE ad_group_ad.ad.type = 'RESPONSIVE_SEARCH_AD'",
    "AND campaign.advertising_channel_type = 'SEARCH'",
    "AND campaign.status = 'ENABLED'",
    "AND ad_group.status = 'ENABLED'",
    "AND ad_group_ad.status = 'ENABLED'",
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
  var subject = 'RSA Low assets: ' + report.summary.lowListed + ' to review (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'tier', 'exposedCost', 'campaign', 'adGroup', 'adId', 'fieldType', 'assetText', 'pinnedField', 'assetImpressions',
    'assetSharePct', 'adImpressions', 'adCost', 'adConversions', 'adStrength', 'enabledOfType', 'lowInAds', 'ratedGoodElsewhere',
    'bestInAd', 'suggestedAction',
  ];
  var body = report.rows.map(function(r) {
    return [
      r.tier, r.exposedCost, r.campaign, r.adGroup, r.adId, r.fieldType, r.assetText, r.pinnedField, r.assetImpressions,
      r.assetSharePct, r.adImpressions, r.adCost, r.adConversions, r.adStrength, r.enabledOfType, r.lowInAds, r.ratedGoodElsewhere,
      r.bestInAd, r.suggestedAction,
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

function mapAssetRow(row) {
  var c = row.campaign || {};
  var g = row.adGroup || {};
  var aga = row.adGroupAd || {};
  var v = row.adGroupAdAssetView || {};
  var a = row.asset || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '', adGroupId: String(g.id), adGroupName: g.name || '',
    adId: String((aga.ad || {}).id), fieldType: String(v.fieldType || ''), label: String(v.performanceLabel || 'UNSPECIFIED'),
    pinnedField: String(v.pinnedField || 'UNSPECIFIED'), enabled: v.enabled !== false && v.enabled !== 'false',
    assetId: String(a.id), text: String((a.textAsset || {}).text || ''), impressions: Number(m.impressions || 0),
  };
}

function mapAdRow(row) {
  var c = row.campaign || {};
  var g = row.adGroup || {};
  var aga = row.adGroupAd || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), adGroupId: String(g.id), adId: String((aga.ad || {}).id), adStrength: String(aga.adStrength || ''),
    impressions: Number(m.impressions || 0), clicks: Number(m.clicks || 0),
    costMicros: Number(m.costMicros || 0), conversions: Number(m.conversions || 0),
  };
}

function round1(value) { return Math.round(value * 10) / 10; }
function round2(value) { return Math.round(value * 100) / 100; }

var RATED = { LOW: true, GOOD: true, BEST: true };

function isPinned(pinnedField) {
  return /^(HEADLINE|DESCRIPTION)_\d+$/.test(pinnedField);
}

function normalizeText(text) {
  return String(text).toLowerCase().replace(/\s+/g, ' ').trim();
}

/** An ad is identified by ad group and ad ID; the same ad ID cannot repeat across ad groups in practice, but the key is safe either way. */
function adKey(r) { return r.adGroupId + ':' + r.adId; }

/** Sum asset rows per (ad, field type, asset). Reports can return the same linkage on several rows. */
function groupAds(assetRows, adRows) {
  var ads = {};
  adRows.forEach(function(r) {
    var k = adKey(r);
    var ad = ads[k] || (ads[k] = {
      key: k, adId: r.adId, adGroupId: r.adGroupId, campaignId: r.campaignId, adStrength: r.adStrength,
      impressions: 0, clicks: 0, costMicros: 0, conversions: 0, assets: {}, campaignName: '', adGroupName: '',
    });
    ad.impressions += r.impressions;
    ad.clicks += r.clicks;
    ad.costMicros += r.costMicros;
    ad.conversions += r.conversions;
    if (r.adStrength) ad.adStrength = r.adStrength;
  });
  var orphanAssetRows = 0;
  assetRows.forEach(function(r) {
    if (!r.enabled) return;
    if (r.fieldType !== 'HEADLINE' && r.fieldType !== 'DESCRIPTION') return;
    var ad = ads[adKey(r)];
    if (!ad) { orphanAssetRows++; return; }
    ad.campaignName = r.campaignName;
    ad.adGroupName = r.adGroupName;
    var k = r.fieldType + ':' + r.assetId;
    var asset = ad.assets[k] || (ad.assets[k] = {
      assetId: r.assetId, fieldType: r.fieldType, text: r.text, label: r.label, pinnedField: r.pinnedField, impressions: 0,
    });
    asset.impressions += r.impressions;
    if (RATED[r.label]) asset.label = r.label;
    if (isPinned(r.pinnedField)) asset.pinnedField = r.pinnedField;
  });
  var list = Object.keys(ads).map(function(k) {
    var ad = ads[k];
    ad.cost = round2(ad.costMicros / 1e6);
    ad.assetList = Object.keys(ad.assets).map(function(a) { return ad.assets[a]; });
    return ad;
  });
  return { ads: list, orphanAssetRows: orphanAssetRows };
}

function buildReport(assetRows, adRows, window, config) {
  var grouped = groupAds(assetRows, adRows);
  var summary = {
    adsRead: grouped.ads.length, adsJudged: 0, thinAds: 0, unratedAds: 0, assetsInJudgedAds: 0, ratedAssets: 0,
    lowListed: 0, pinnedLowSole: 0, pinnedLow: 0, lowAddFirst: 0, exposedCost: 0, labelCoveragePct: null,
  };

  // How often each text is rated Low, Good or Best across judged ads.
  var textLabels = {};
  var judged = grouped.ads.filter(function(ad) {
    if (!ad.assetList.length) return false;
    if (ad.impressions < config.minAdImpressions) { summary.thinAds++; return false; }
    return true;
  });
  judged.forEach(function(ad) {
    summary.adsJudged++;
    var rated = 0;
    ad.assetList.forEach(function(a) {
      summary.assetsInJudgedAds++;
      if (!RATED[a.label]) return;
      rated++;
      var t = textLabels[a.fieldType + ':' + normalizeText(a.text)] || (textLabels[a.fieldType + ':' + normalizeText(a.text)] = { LOW: 0, GOOD: 0, BEST: 0 });
      t[a.label]++;
    });
    summary.ratedAssets += rated;
    if (rated === 0) summary.unratedAds++;
  });
  summary.labelCoveragePct = summary.assetsInJudgedAds > 0 ? round1(100 * summary.ratedAssets / summary.assetsInJudgedAds) : null;

  var rows = [];
  judged.forEach(function(ad) {
    var enabledCount = { HEADLINE: 0, DESCRIPTION: 0 };
    var pinCount = {};
    ad.assetList.forEach(function(a) {
      enabledCount[a.fieldType]++;
      if (isPinned(a.pinnedField)) pinCount[a.pinnedField] = (pinCount[a.pinnedField] || 0) + 1;
    });
    var best = ad.assetList.filter(function(a) { return a.label === 'BEST'; }).map(function(a) { return a.text; });

    ad.assetList.forEach(function(a) {
      if (a.label !== 'LOW') return;
      var minimum = a.fieldType === 'HEADLINE' ? 3 : 2;
      var tier;
      var action;
      if (isPinned(a.pinnedField) && pinCount[a.pinnedField] === 1) {
        tier = 'pinned_low_sole';
        action = 'Pinned alone to ' + a.pinnedField + ', so it shows whenever that position is filled: unpin it, or pin a stronger asset beside it, then replace it';
        summary.pinnedLowSole++;
      } else if (isPinned(a.pinnedField)) {
        tier = 'pinned_low';
        action = 'Pinned to ' + a.pinnedField + ' with ' + (pinCount[a.pinnedField] - 1) + ' other asset(s): replace it within the pinned set';
        summary.pinnedLow++;
      } else if (enabledCount[a.fieldType] <= minimum) {
        tier = 'low_add_first';
        action = 'Only ' + enabledCount[a.fieldType] + ' ' + a.fieldType.toLowerCase() + 's enabled: add a replacement before removing this one';
        summary.lowAddFirst++;
      } else {
        tier = 'low';
        action = 'Add a replacement ' + a.fieldType.toLowerCase() + ', then remove this one';
      }
      // A headline impression shows up to 3 headlines and a description impression up to 2, so the share is per position set, capped at 100.
      var rawShare = ad.impressions > 0 ? Math.min(1, a.impressions / ad.impressions) : 0;
      var share = round1(100 * rawShare);
      var exposed = round2(ad.cost * rawShare);
      var t = textLabels[a.fieldType + ':' + normalizeText(a.text)] || { LOW: 1, GOOD: 0, BEST: 0 };
      summary.lowListed++;
      summary.exposedCost = round2(summary.exposedCost + exposed);
      rows.push({
        tier: tier, exposedCost: exposed, campaign: ad.campaignName, adGroup: ad.adGroupName, adGroupId: ad.adGroupId, adId: ad.adId,
        fieldType: a.fieldType, assetId: a.assetId, assetText: a.text, pinnedField: isPinned(a.pinnedField) ? a.pinnedField : '',
        assetImpressions: a.impressions, assetSharePct: share, adImpressions: ad.impressions, adCost: ad.cost,
        adConversions: round2(ad.conversions), adStrength: ad.adStrength, enabledOfType: enabledCount[a.fieldType],
        lowInAds: t.LOW, ratedGoodElsewhere: t.GOOD + t.BEST, bestInAd: best.join(' | '), suggestedAction: action,
      });
    });
  });

  rows.sort(function(a, b) {
    return (b.exposedCost - a.exposedCost) || (a.adId < b.adId ? -1 : a.adId > b.adId ? 1 : 0) || (a.assetId < b.assetId ? -1 : 1);
  });

  // Same text rated Low in two or more ads: a copy problem rather than a fit problem in one ad group.
  var repeatLow = Object.keys(textLabels).filter(function(k) { return textLabels[k].LOW >= 2; }).map(function(k) {
    var i = k.indexOf(':');
    return { fieldType: k.slice(0, i), text: k.slice(i + 1), lowInAds: textLabels[k].LOW, ratedGoodElsewhere: textLabels[k].GOOD + textLabels[k].BEST };
  }).sort(function(a, b) { return (b.lowInAds - a.lowInAds) || (a.text < b.text ? -1 : 1); });

  var heartbeat = 'Ran ' + window.start + '..' + window.end + '. ' + summary.adsRead + ' enabled RSAs read, ' + summary.adsJudged +
    ' with ' + config.minAdImpressions + '+ impressions, ' + summary.lowListed + ' Low assets listed (' + summary.pinnedLowSole +
    ' pinned alone to a position), exposed cost ' + summary.exposedCost + '. ' +
    (summary.labelCoveragePct === null ? 'No judged ads. ' : summary.labelCoveragePct + '% of assets in judged ads carry a Low/Good/Best rating. ') +
    'Read-only: nothing was changed.';

  return {
    window: window, summary: summary, heartbeat: heartbeat, rows: rows, repeatLow: repeatLow,
    orphanAssetRows: grouped.orphanAssetRows, firstChecks: FIRST_CHECKS,
  };
}

function formatReportLines(report, maxRows) {
  var lines = [report.heartbeat];
  var s = report.summary;
  if (s.labelCoveragePct !== null && s.labelCoveragePct < CONFIG.minLabelCoveragePct) {
    lines.push('Note: few assets carry a rating. Ratings need traffic, and Google has been moving RSA reporting toward per-asset ' +
      'metrics in the UI; if this stays low across runs, check the Assets view before trusting an empty queue.');
  }
  lines.push(s.thinAds + ' ads had too few impressions to judge; ' + s.unratedAds + ' judged ads had no rated asset at all; ' +
    s.lowAddFirst + ' Low assets sit in ads at the minimum asset count.');
  lines.push('');
  report.rows.slice(0, maxRows).forEach(function(r) {
    lines.push('[' + r.tier + '] exposed ' + r.exposedCost + ' | ' + r.campaign + ' > ' + r.adGroup + ' (ad ' + r.adId + ', ' +
      r.adStrength.toLowerCase() + ') | ' + r.fieldType.toLowerCase() + ' "' + r.assetText + '"' + (r.pinnedField ? ' pinned ' + r.pinnedField : '') +
      ' | shown in ' + r.assetSharePct + '% of ' + r.adImpressions + ' impressions, ad cost ' + r.adCost +
      (r.lowInAds > 1 ? ' | Low in ' + r.lowInAds + ' ads' : '') + (r.ratedGoodElsewhere ? ' | rated Good/Best in ' + r.ratedGoodElsewhere + ' other ad(s)' : '') +
      (r.bestInAd ? ' | Best here: ' + r.bestInAd : '') + ' | ' + r.suggestedAction);
  });
  if (report.rows.length > maxRows) lines.push('... ' + (report.rows.length - maxRows) + ' more rows (see the Sheet).');
  if (report.repeatLow.length) {
    lines.push('');
    lines.push('Same text rated Low in two or more ads (a copy question, not one ad group\'s fit):');
    report.repeatLow.slice(0, 10).forEach(function(r) {
      lines.push('  ' + r.fieldType.toLowerCase() + ' "' + r.text + '" | Low in ' + r.lowInAds + ' ads' +
        (r.ratedGoodElsewhere ? ', Good/Best in ' + r.ratedGoodElsewhere : ''));
    });
  }
  lines.push('');
  lines.push(report.firstChecks);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    CONFIG: CONFIG, computeWindow: computeWindow, mapAssetRow: mapAssetRow, mapAdRow: mapAdRow, isPinned: isPinned,
    groupAds: groupAds, buildReport: buildReport, formatReportLines: formatReportLines, assetQuery: assetQuery, adQuery: adQuery,
  };
}
