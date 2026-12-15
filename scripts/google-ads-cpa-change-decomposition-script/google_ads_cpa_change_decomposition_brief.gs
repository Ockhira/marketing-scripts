/**
 * Google Ads CPA change decomposition brief
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Every week someone asks why account CPA moved. Cost per conversion is cost
 * per click divided by conversion rate, so any change in CPA splits exactly
 * into three parts:
 *   - cost per click inside campaigns (auctions, bids, targets, Quality Score)
 *   - conversion rate inside campaigns (query mix, landing page, tracking)
 *   - campaign mix (clicks moving toward campaigns with a different CPC or
 *     conversion rate: budget moves, new or paused campaigns)
 * The three factors multiply to the CPA ratio, so the parts always add up to
 * the whole change; nothing is left as "other".
 *
 * The script compares the last periodDays (ending endOffsetDays ago, so recent
 * conversions have time to report) with the periodDays before that, states the
 * split in percent and in currency, ranks campaigns by how much each one alone
 * moved account CPA, and says when the change is inside the range conversion
 * counts produce by chance at this volume.
 *
 * Preview covers every AdsApp call below, but email still sends and the Sheet
 * still writes during a preview if CONFIG.emailAddress or CONFIG.sheetUrl are
 * set, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when the account had no conversions to split.
 */

var CONFIG = {
  periodDays: 7,                   // Length of each compared period.
  endOffsetDays: 3,                // Current period ends this many days ago (conversion lag trim).
  channelTypes: [],                // Empty = every channel. Example: ['SEARCH'] for a Search-only brief.
  minAccountConversions: 30,       // Below this in either period the brief is marked low volume.
  minCampaignConversions: 5,       // A campaign's conversion-rate change is judged only above this in both periods.
  noiseZ: 2,                       // Width of the chance band, in standard errors of the conversion count.
  maxCampaignsToLog: 15,
  emailAddress: '',                // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                    // Leave blank to skip Sheets output. Writes live even during Preview.
};

var FIRST_CHECKS = 'Where to look next. Cost per click: Auction Insights for a new or more aggressive competitor, and the change history ' +
  'for bid, target or budget edits. Conversion rate: search terms for a shift in query mix, the landing page and site for recent ' +
  'releases or price changes, and conversion action status for a tag that stopped firing. Campaign mix: which campaigns gained ' +
  'or lost clicks and whether that was a budget decision. Under Target CPA or Maximize conversions a lower conversion rate bought ' +
  'with cheaper clicks can be intended. Conversion counts behave noisier than the chance band assumes, so treat a change near the ' +
  'band as unproven. This report changes nothing.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var periods = computePeriods(todayYmd, CONFIG);

  var priorRows = runSearch(campaignQuery(periods.prior, CONFIG)).map(mapCampaignRow);
  var currentRows = runSearch(campaignQuery(periods.current, CONFIG)).map(mapCampaignRow);

  var report = buildReport(priorRows, currentRows, periods, CONFIG);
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

function campaignQuery(range, config) {
  var lines = [
    'SELECT campaign.id, campaign.name, campaign.advertising_channel_type, campaign.bidding_strategy_type,',
    'metrics.cost_micros, metrics.clicks, metrics.impressions, metrics.conversions',
    'FROM campaign',
    'WHERE metrics.cost_micros > 0',
    "AND segments.date BETWEEN '" + range.start + "' AND '" + range.end + "'",
  ];
  if (config.channelTypes && config.channelTypes.length) {
    lines.push('AND campaign.advertising_channel_type IN (' +
      config.channelTypes.map(function(t) { return "'" + t + "'"; }).join(', ') + ')');
  }
  return lines.join(' ');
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
  formatReportLines(report, CONFIG.maxCampaignsToLog).forEach(function(line) {
    Logger.log(line);
  });
}

function sendEmail(report, address, accountName) {
  var subject = 'CPA change brief: ' + report.headline + ' (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 25).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'campaign', 'channel', 'bidding', 'driver', 'impactOnAccountCpa', 'priorCost', 'currentCost', 'priorClicks', 'currentClicks',
    'priorConversions', 'currentConversions', 'priorCpc', 'currentCpc', 'cpcChangePct', 'priorCvrPct', 'currentCvrPct',
    'cvrChangePct', 'priorCpa', 'currentCpa', 'priorClickSharePct', 'currentClickSharePct', 'note',
  ];
  var body = report.campaigns.map(function(r) {
    return headers.map(function(h) { return r[h] === null || r[h] === undefined ? '' : r[h]; });
  });
  var pad = function(arr) { return arr.concat(new Array(headers.length - arr.length).fill('')); };
  var values = [pad(['Heartbeat', report.heartbeat])]
    .concat(report.factors.map(function(f) { return pad([f.label, f.effectPct, f.cpaPoints, f.sharePct]); }))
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

function computePeriods(todayYmd, config) {
  var end = addDaysYmd(todayYmd, -config.endOffsetDays);
  var start = addDaysYmd(end, -(config.periodDays - 1));
  var priorEnd = addDaysYmd(start, -1);
  return {
    current: { start: start, end: end },
    prior: { start: addDaysYmd(priorEnd, -(config.periodDays - 1)), end: priorEnd },
  };
}

function mapCampaignRow(row) {
  var c = row.campaign || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '', channelType: String(c.advertisingChannelType || ''),
    biddingStrategyType: String(c.biddingStrategyType || ''), costMicros: Number(m.costMicros || 0),
    clicks: Number(m.clicks || 0), impressions: Number(m.impressions || 0), conversions: Number(m.conversions || 0),
  };
}

function round2(value) { return Math.round(value * 100) / 100; }
function round1(value) { return Math.round(value * 10) / 10; }
function pct(ratio) { return round1(100 * (ratio - 1)); }

/** Sums rows per campaign. Returns { byId, total }. */
function aggregate(rows) {
  var byId = {};
  var total = { costMicros: 0, clicks: 0, conversions: 0 };
  rows.forEach(function(r) {
    var c = byId[r.campaignId] || (byId[r.campaignId] = {
      id: r.campaignId, name: r.campaignName, channel: r.channelType, bidding: r.biddingStrategyType,
      costMicros: 0, clicks: 0, conversions: 0,
    });
    if (r.campaignName) c.name = r.campaignName;
    c.costMicros += r.costMicros;
    c.clicks += r.clicks;
    c.conversions += r.conversions;
    total.costMicros += r.costMicros;
    total.clicks += r.clicks;
    total.conversions += r.conversions;
  });
  Object.keys(byId).forEach(function(id) { byId[id].cost = byId[id].costMicros / 1e6; });
  total.cost = total.costMicros / 1e6;
  return { byId: byId, total: total };
}

function rates(x) {
  return {
    cpc: x.clicks > 0 ? x.cost / x.clicks : null,
    cvr: x.clicks > 0 ? x.conversions / x.clicks : null,
    cpa: x.conversions > 0 ? x.cost / x.conversions : null,
  };
}

var FACTOR_LABELS = {
  cpc: 'Cost per click inside campaigns',
  cvr: 'Conversion rate inside campaigns',
  mix: 'Campaign mix (clicks moving between campaigns)',
};

function buildReport(priorRows, currentRows, periods, config) {
  var P = aggregate(priorRows);
  var C = aggregate(currentRows);
  var p = rates(P.total);
  var c = rates(C.total);
  var ids = Object.keys(P.byId).concat(Object.keys(C.byId).filter(function(id) { return !P.byId[id]; }));

  var account = {
    priorCost: round2(P.total.cost), currentCost: round2(C.total.cost),
    priorClicks: P.total.clicks, currentClicks: C.total.clicks,
    priorConversions: round2(P.total.conversions), currentConversions: round2(C.total.conversions),
    priorCpc: p.cpc === null ? null : round2(p.cpc), currentCpc: c.cpc === null ? null : round2(c.cpc),
    priorCvrPct: p.cvr === null ? null : round2(100 * p.cvr), currentCvrPct: c.cvr === null ? null : round2(100 * c.cvr),
    priorCpa: p.cpa === null ? null : round2(p.cpa), currentCpa: c.cpa === null ? null : round2(c.cpa),
    cpaChangePct: p.cpa !== null && c.cpa !== null ? pct(c.cpa / p.cpa) : null,
  };

  var report = {
    periods: periods, account: account, status: 'split', lowVolume: false, withinNoise: false, noiseBandPct: null,
    factors: [], leadFactor: null, campaigns: [], notes: [], headline: '', verdict: '', heartbeat: '', firstChecks: FIRST_CHECKS,
  };

  if (p.cpa === null || c.cpa === null) {
    report.status = 'cannot_split';
    report.notes.push(P.total.clicks === 0 && C.total.clicks === 0
      ? 'No clicks with cost in either period.'
      : 'No conversions in the ' + (p.cpa === null ? 'prior' : 'current') + ' period, so there is no CPA to compare.');
  } else {
    // Counterfactual rates at the prior click mix. A campaign with no current clicks keeps its prior rate,
    // so a stopped or new campaign moves the account only through the mix factor.
    var cpcCf = 0;
    var cvrCf = 0;
    Object.keys(P.byId).forEach(function(id) {
      var a = P.byId[id];
      if (a.clicks <= 0) return;
      var w = a.clicks / P.total.clicks;
      var b = C.byId[id];
      var useCurrent = b && b.clicks > 0;
      cpcCf += w * (useCurrent ? b.cost / b.clicks : a.cost / a.clicks);
      cvrCf += w * (useCurrent ? b.conversions / b.clicks : a.conversions / a.clicks);
    });

    var logCpa = Math.log(c.cpa / p.cpa);
    var cpcEffect = Math.log(cpcCf / p.cpc);
    var mixEffect = Math.log(c.cpc / cpcCf);
    var cvrEffect;
    if (cvrCf > 0) {
      cvrEffect = -Math.log(cvrCf / p.cvr);
      mixEffect += -Math.log(c.cvr / cvrCf);
    } else {
      // Every converting click now comes from campaigns without prior clicks; the conversion-rate change cannot be
      // separated from mix, so it is all reported as conversion rate.
      cvrEffect = -Math.log(c.cvr / p.cvr);
      report.notes.push('Conversion rate could not be separated from campaign mix: no campaign with prior clicks converted this period.');
    }

    var cpaDelta = c.cpa - p.cpa;
    [['cpc', cpcEffect], ['cvr', cvrEffect], ['mix', mixEffect]].forEach(function(pair) {
      var share = Math.abs(logCpa) > 1e-9 ? pair[1] / logCpa : null;
      report.factors.push({
        key: pair[0], label: FACTOR_LABELS[pair[0]], effectPct: pct(Math.exp(pair[1])),
        cpaPoints: share === null ? 0 : round2(cpaDelta * share), sharePct: share === null ? null : round1(100 * share),
        logEffect: pair[1],
      });
    });

    // Chance band: Poisson standard error of the log conversion ratio, clicks and cost treated as fixed.
    var se = Math.sqrt(1 / P.total.conversions + 1 / C.total.conversions);
    report.noiseBandPct = round1(100 * (Math.exp(config.noiseZ * se) - 1));
    report.withinNoise = Math.abs(logCpa) < config.noiseZ * se;
    report.lowVolume = Math.min(P.total.conversions, C.total.conversions) < config.minAccountConversions;

    // Lead factor: the largest effect pushing in the direction CPA moved.
    var dir = logCpa >= 0 ? 1 : -1;
    var lead = report.factors.slice().sort(function(x, y) { return dir * (y.logEffect - x.logEffect); })[0];
    report.leadFactor = lead.key;
  }

  report.campaigns = buildCampaignRows(ids, P, C, p, c, config);
  if (report.status === 'split' && account.cpaChangePct < 0) {
    report.campaigns.sort(function(a, b) { return (a.impactOnAccountCpa - b.impactOnAccountCpa) || (a.campaignId < b.campaignId ? -1 : 1); });
  }
  var trackingRows = report.campaigns.filter(function(r) { return r.driver === 'check_tracking'; });
  if (trackingRows.length) {
    report.notes.push(trackingRows.length + ' campaign(s) kept their clicks but lost at least half their conversions: check conversion tracking before reading the split as performance.');
  }
  if (config.endOffsetDays < 2) {
    report.notes.push('The current period ends less than 2 days ago; late conversions will make its CPA look worse than it is.');
  }

  writeSummary(report, periods, config);
  report.factors.forEach(function(f) { delete f.logEffect; });
  return report;
}

function buildCampaignRows(ids, P, C, p, c, config) {
  var rows = ids.map(function(id) {
    var a = P.byId[id] || null;
    var b = C.byId[id] || null;
    var ra = a ? rates(a) : { cpc: null, cvr: null, cpa: null };
    var rb = b ? rates(b) : { cpc: null, cvr: null, cpa: null };
    var meta = b || a;
    var aConv = a ? a.conversions : 0;
    var bConv = b ? b.conversions : 0;
    var thick = aConv >= config.minCampaignConversions && bConv >= config.minCampaignConversions;

    // Account CPA if only this campaign had changed and every other campaign stayed at its prior numbers.
    var impact = null;
    if (p.cpa !== null) {
      var cost = P.total.cost - (a ? a.cost : 0) + (b ? b.cost : 0);
      var conv = P.total.conversions - aConv + bConv;
      impact = conv > 0 ? round2(cost / conv - p.cpa) : null;
    }

    var cpcRatio = ra.cpc !== null && rb.cpc !== null ? rb.cpc / ra.cpc : null;
    var cvrRatio = ra.cvr && rb.cvr !== null ? rb.cvr / ra.cvr : null;
    var driver;
    var note = '';
    if (!a || a.clicks === 0) { driver = 'new'; note = 'No clicks in the prior period'; }
    else if (!b || b.clicks === 0) { driver = 'stopped'; note = 'No clicks in the current period'; }
    else if (aConv >= config.minCampaignConversions && b.clicks >= 0.7 * a.clicks && bConv <= 0.5 * aConv) {
      driver = 'check_tracking';
      note = 'Clicks held but conversions fell by half or more: check the conversion action before the bids';
    } else if (!thick) {
      driver = cpcRatio !== null && Math.abs(Math.log(cpcRatio)) >= 0.1 ? (cpcRatio > 1 ? 'cpc_up' : 'cpc_down') : 'thin_volume';
      note = 'Under ' + config.minCampaignConversions + ' conversions in a period: conversion rate not judged';
    } else {
      var lc = Math.log(cpcRatio);
      var lv = cvrRatio > 0 ? Math.log(cvrRatio) : -Infinity;
      if (Math.abs(lc) < 0.05 && Math.abs(lv) < 0.05) {
        driver = 'steady_rates';
        note = 'CPC and conversion rate within 5%: any effect on the account is through its share of clicks';
      } else if (Math.abs(lc) >= Math.abs(lv)) driver = lc >= 0 ? 'cpc_up' : 'cpc_down';
      else driver = lv >= 0 ? 'cvr_up' : 'cvr_down';
    }
    return {
      campaignId: id, campaign: meta.name, channel: meta.channel, bidding: meta.bidding, driver: driver,
      impactOnAccountCpa: impact,
      priorCost: a ? round2(a.cost) : 0, currentCost: b ? round2(b.cost) : 0,
      priorClicks: a ? a.clicks : 0, currentClicks: b ? b.clicks : 0,
      priorConversions: round2(aConv), currentConversions: round2(bConv),
      priorCpc: ra.cpc === null ? null : round2(ra.cpc), currentCpc: rb.cpc === null ? null : round2(rb.cpc),
      cpcChangePct: cpcRatio === null ? null : pct(cpcRatio),
      priorCvrPct: ra.cvr === null ? null : round2(100 * ra.cvr), currentCvrPct: rb.cvr === null ? null : round2(100 * rb.cvr),
      cvrChangePct: cvrRatio === null || !thick ? null : pct(cvrRatio),
      priorCpa: ra.cpa === null ? null : round2(ra.cpa), currentCpa: rb.cpa === null ? null : round2(rb.cpa),
      priorClickSharePct: a && P.total.clicks ? round1(100 * a.clicks / P.total.clicks) : 0,
      currentClickSharePct: b && C.total.clicks ? round1(100 * b.clicks / C.total.clicks) : 0,
      note: note,
    };
  });
  rows.sort(function(x, y) {
    var ix = x.impactOnAccountCpa === null ? -Infinity : x.impactOnAccountCpa;
    var iy = y.impactOnAccountCpa === null ? -Infinity : y.impactOnAccountCpa;
    return (iy - ix) || (x.campaignId < y.campaignId ? -1 : 1);
  });
  return rows;
}

function signed(n) { return (n > 0 ? '+' : '') + n; }

function writeSummary(report, periods, config) {
  var a = report.account;
  var range = 'Prior ' + periods.prior.start + '..' + periods.prior.end + ' vs current ' + periods.current.start + '..' + periods.current.end + '. ';
  if (report.status === 'cannot_split') {
    report.headline = 'no split (' + (a.currentConversions === 0 ? 'no current conversions' : 'no prior conversions') + ')';
    report.verdict = 'No split this run: ' + report.notes[0];
  } else {
    var dirWord = a.cpaChangePct > 0 ? 'rose' : a.cpaChangePct < 0 ? 'fell' : 'held';
    report.headline = 'CPA ' + signed(a.cpaChangePct) + '%';
    var lead = report.factors.filter(function(f) { return f.key === report.leadFactor; })[0];
    var parts = report.factors.map(function(f) { return f.label.toLowerCase() + ' ' + signed(f.effectPct) + '% (' + signed(f.cpaPoints) + ')'; });
    report.verdict = 'CPA ' + dirWord + ' ' + Math.abs(a.cpaChangePct) + '% from ' + a.priorCpa + ' to ' + a.currentCpa +
      '. Effect on CPA: ' + parts.join('; ') + '. ' +
      (a.cpaChangePct === 0 ? '' : 'Largest part: ' + lead.label.toLowerCase() + '. ') +
      (report.withinNoise
        ? 'At ' + a.priorConversions + ' and ' + a.currentConversions + ' conversions, a CPA move under about ' + report.noiseBandPct +
          '% can come from conversion counts alone, so this change is not yet a trend.'
        : 'The change is larger than the ' + report.noiseBandPct + '% chance band for this volume.') +
      (report.lowVolume ? ' Low volume: under ' + config.minAccountConversions + ' conversions in a period.' : '');
  }
  report.heartbeat = range + Object.keys(indexById(report.campaigns)).length + ' campaigns with spend read. ' + report.verdict +
    ' Read-only: nothing was changed.';
}

function indexById(rows) {
  var o = {};
  rows.forEach(function(r) { o[r.campaignId] = r; });
  return o;
}

function formatReportLines(report, maxRows) {
  var a = report.account;
  var lines = [report.heartbeat];
  report.notes.forEach(function(n) { lines.push('Note: ' + n); });
  lines.push('Account: cost ' + a.priorCost + ' -> ' + a.currentCost + ', clicks ' + a.priorClicks + ' -> ' + a.currentClicks +
    ', conversions ' + a.priorConversions + ' -> ' + a.currentConversions + ', CPC ' + a.priorCpc + ' -> ' + a.currentCpc +
    ', conversion rate ' + a.priorCvrPct + '% -> ' + a.currentCvrPct + '%, CPA ' + a.priorCpa + ' -> ' + a.currentCpa + '.');
  report.factors.forEach(function(f) {
    lines.push('  ' + f.label + ': ' + signed(f.effectPct) + '% on CPA, ' + signed(f.cpaPoints) + ' in currency' +
      (f.sharePct === null ? '' : ', ' + f.sharePct + '% of the change'));
  });
  lines.push('');
  lines.push('Campaigns, by how much each alone moved account CPA:');
  report.campaigns.slice(0, maxRows).forEach(function(r) {
    lines.push('[' + r.driver + '] ' + (r.impactOnAccountCpa === null ? 'n/a' : signed(r.impactOnAccountCpa)) + ' | ' + r.campaign +
      ' (' + r.channel.toLowerCase() + ', ' + r.bidding.toLowerCase() + ') | cost ' + r.priorCost + ' -> ' + r.currentCost +
      ', clicks ' + r.priorClicks + ' -> ' + r.currentClicks + ' (share ' + r.priorClickSharePct + '% -> ' + r.currentClickSharePct + '%)' +
      ', conv ' + r.priorConversions + ' -> ' + r.currentConversions +
      (r.cpcChangePct === null ? '' : ', CPC ' + signed(r.cpcChangePct) + '%') +
      (r.cvrChangePct === null ? '' : ', conv rate ' + signed(r.cvrChangePct) + '%') +
      (r.note ? ' | ' + r.note : ''));
  });
  if (report.campaigns.length > maxRows) lines.push('... ' + (report.campaigns.length - maxRows) + ' more campaigns (see the Sheet).');
  if (!report.campaigns.length) lines.push('No campaign had spend in either period.');
  lines.push('');
  lines.push(report.firstChecks);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    CONFIG: CONFIG, computePeriods: computePeriods, mapCampaignRow: mapCampaignRow, aggregate: aggregate,
    buildReport: buildReport, formatReportLines: formatReportLines, campaignQuery: campaignQuery,
  };
}
