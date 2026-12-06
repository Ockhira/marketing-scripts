/**
 * Google Ads bid-strategy change post-mortem
 *
 * Read-only Google Ads Script. Run it in Preview first.
 *
 * Finds Search and Shopping campaign edits to the bidding strategy or its
 * target in the account's change history (the last 30 days, which is as far
 * back as change history can be queried), then compares each campaign's cost
 * per conversion before the change with its cost per conversion after the
 * learning window has passed. Days inside the learning window are left out of
 * both sides. The list is a review queue: it says which changes appear to
 * have helped or hurt, and which are still too young to judge. It never edits
 * a campaign, bid strategy, target or budget.
 *
 * Preview covers every AdsApp call below, but email still sends and the Sheet
 * still writes during a preview if CONFIG.emailAddress or CONFIG.sheetUrl are
 * set, so leave both blank while previewing.
 *
 * Heartbeat: every run logs (and, if configured, emails) a summary line, even
 * when nothing qualified.
 */

var CONFIG = {
  lookbackDays: 30,               // Change history can be queried 30 days back; do not raise.
  baselineDays: 28,               // Days before the change used as the "before" side.
  learningDays: 14,               // Days from the change left out of both sides. Google says learning can take about 50 conversions or 3 conversion cycles; raise this for slow conversion lags.
  minAfterDays: 7,                // Days after the learning window needed before a change is judged.
  minConversionsPerSide: 15,      // Each side needs this many conversions to be judged.
  worseMultiple: 1.25,            // After CPA at or above this multiple of before CPA: worse_after.
  betterMultiple: 0.8,            // After CPA at or below this multiple: better_after.
  endOffsetDays: 1,               // 1 = the "after" side ends yesterday.
  maxRowsToLog: 100,
  emailAddress: '',               // Leave blank to skip email. Sends live even during Preview.
  sheetUrl: '',                   // Leave blank to skip Sheets output. Writes live even during Preview.
};

var FIRST_CHECKS = 'Before acting: this compares two periods with no control group, so check for a budget change, a seasonal shift, a tracking change or a conversion-lag effect in the same dates. ' +
  'change history does not record the automated bid moves Smart Bidding makes, and edits to a shared portfolio strategy are not attributed to the campaigns that use it. ' +
  'Reverting a strategy or target is a change you make yourself; this report changes nothing.';

function main() {
  var timeZone = AdsApp.currentAccount().getTimeZone();
  var todayYmd = Utilities.formatDate(new Date(), timeZone, 'yyyy-MM-dd');
  var range = computeRange(todayYmd, CONFIG);

  var events = runSearch(changeQuery(range)).map(mapChangeRow);
  var changes = extractBidChanges(events, CONFIG);
  var ids = uniqueCampaignIds(changes);
  var daily = [];
  for (var i = 0; i < ids.length; i += 50) {
    daily = daily.concat(runSearch(dailyQuery(range, ids.slice(i, i + 50))).map(mapDailyRow));
  }

  var report = buildReport(changes, daily, range, CONFIG, events.length);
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

function changeQuery(range) {
  return [
    'SELECT change_event.change_date_time, change_event.change_resource_type,',
    'change_event.resource_change_operation, change_event.changed_fields,',
    'change_event.campaign, change_event.client_type',
    'FROM change_event',
    "WHERE change_event.change_date_time >= '" + range.changeStart + " 00:00:00'",
    "AND change_event.change_date_time <= '" + range.changeEnd + " 23:59:59'",
    "AND change_event.change_resource_type = 'CAMPAIGN'",
    "AND change_event.resource_change_operation = 'UPDATE'",
    'ORDER BY change_event.change_date_time DESC',
    'LIMIT 10000',
  ].join(' ');
}

function dailyQuery(range, campaignIds) {
  return [
    'SELECT campaign.id, campaign.name, campaign.bidding_strategy_type, campaign.bidding_strategy,',
    'segments.date, metrics.cost_micros, metrics.conversions',
    'FROM campaign',
    "WHERE campaign.status != 'REMOVED'",
    'AND campaign.id IN (' + campaignIds.join(',') + ')',
    "AND segments.date BETWEEN '" + range.metricsStart + "' AND '" + range.end + "'",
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
  var subject = 'Bid-strategy change post-mortem: ' + report.summary.worseCount + ' worse, ' +
    report.summary.betterCount + ' better (' + accountName + ')';
  MailApp.sendEmail(address, subject, formatReportLines(report, 50).join('\n'));
}

function writeToSheet(report, sheetUrl) {
  var sheet = SpreadsheetApp.openByUrl(sheetUrl).getActiveSheet();
  sheet.clearContents();
  var headers = [
    'tier', 'campaign', 'changeDate', 'changedFields', 'beforeCpa', 'afterCpa', 'cpaMultiple',
    'beforeConversions', 'afterConversions', 'afterDays', 'costImpact', 'note',
  ];
  var body = report.rows.map(function(r) {
    return [
      r.tier, r.campaignName, r.changeDate, r.changedFields, r.beforeCpa, r.afterCpa, r.cpaMultiple,
      r.beforeConversions, r.afterConversions, r.afterDays, r.costImpact, r.note,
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

function computeRange(todayYmd, config) {
  var end = addDaysYmd(todayYmd, -config.endOffsetDays);
  var changeStart = addDaysYmd(todayYmd, -config.lookbackDays);
  return {
    changeStart: changeStart,
    changeEnd: todayYmd,
    metricsStart: addDaysYmd(changeStart, -config.baselineDays),
    end: end,
  };
}

function mapChangeRow(row) {
  var e = row.changeEvent || {};
  var fields = e.changedFields;
  if (Array.isArray(fields)) fields = fields.join(',');
  else if (fields && fields.paths) fields = fields.paths.join(',');
  var campaign = e.campaign || '';
  var match = String(campaign).match(/campaigns\/(\d+)/);
  return {
    dateTime: String(e.changeDateTime || ''),
    resourceType: String(e.changeResourceType || ''),
    operation: String(e.resourceChangeOperation || ''),
    changedFields: String(fields || ''),
    campaignId: match ? match[1] : '',
  };
}

function mapDailyRow(row) {
  var c = row.campaign || {};
  var s = row.segments || {};
  var m = row.metrics || {};
  return {
    campaignId: String(c.id), campaignName: c.name || '',
    strategyType: c.biddingStrategyType === undefined ? '' : String(c.biddingStrategyType),
    portfolio: Boolean(c.biddingStrategy),
    date: String(s.date || ''),
    cost: Number(m.costMicros || 0) / 1e6,
    conversions: Number(m.conversions || 0),
  };
}

var BID_FIELD_PATTERN = /(^|[,.])(bidding_strategy|bidding_strategy_type|manual_cpc|manual_cpm|maximize_conversions|maximize_conversion_value|target_cpa|target_roas|target_spend|target_impression_share|percent_cpc|enhanced_cpc_enabled)([,.]|$)/;

/** Keep campaign UPDATE events whose changed fields touch bidding. */
function extractBidChanges(events, config) {
  var out = [];
  events.forEach(function(e) {
    if (!e.campaignId || !e.dateTime) return;
    if (e.resourceType && e.resourceType !== 'CAMPAIGN') return;
    if (e.operation && e.operation !== 'UPDATE') return;
    if (!BID_FIELD_PATTERN.test(e.changedFields)) return;
    out.push({ campaignId: e.campaignId, date: e.dateTime.slice(0, 10), changedFields: e.changedFields });
  });
  // One change per campaign per day: the same edit session often writes several events.
  var seen = {};
  var unique = [];
  out.sort(function(a, b) { return a.campaignId.localeCompare(b.campaignId) || a.date.localeCompare(b.date); });
  out.forEach(function(c) {
    var key = c.campaignId + '|' + c.date;
    if (seen[key]) {
      if (seen[key].changedFields.indexOf(c.changedFields) < 0) seen[key].changedFields += ',' + c.changedFields;
      return;
    }
    seen[key] = c;
    unique.push(c);
  });
  return unique;
}

function uniqueCampaignIds(changes) {
  var seen = {};
  changes.forEach(function(c) { seen[c.campaignId] = true; });
  return Object.keys(seen).sort();
}

function round2(value) { return Math.round(value * 100) / 100; }

function sumWindow(series, from, to) {
  var cost = 0, conv = 0, days = 0;
  Object.keys(series).forEach(function(d) {
    if (d >= from && d <= to) { cost += series[d].cost; conv += series[d].conversions; days++; }
  });
  return { cost: cost, conversions: conv, days: days };
}

function buildReport(changes, daily, range, config, totalEvents) {
  var byCampaign = {};
  daily.forEach(function(r) {
    var c = byCampaign[r.campaignId] || (byCampaign[r.campaignId] = {
      name: r.campaignName, portfolio: false, strategyType: r.strategyType, series: {},
    });
    c.portfolio = c.portfolio || r.portfolio;
    var d = c.series[r.date] || (c.series[r.date] = { cost: 0, conversions: 0 });
    d.cost += r.cost; d.conversions += r.conversions;
  });

  var counts = { eventsRead: totalEvents || 0, bidChanges: changes.length, campaignsChanged: 0, portfolioCampaigns: 0, noMetrics: 0, worse: 0, better: 0, unclear: 0, tooEarly: 0, thin: 0 };
  var rows = [];
  var perCampaign = {};
  changes.forEach(function(ch) {
    (perCampaign[ch.campaignId] = perCampaign[ch.campaignId] || []).push(ch);
  });

  Object.keys(perCampaign).sort().forEach(function(id) {
    var list = perCampaign[id].sort(function(a, b) { return a.date.localeCompare(b.date); });
    var camp = byCampaign[id];
    counts.campaignsChanged++;
    if (!camp) { counts.noMetrics += list.length; return; }
    if (camp.portfolio) counts.portfolioCampaigns++;
    list.forEach(function(ch, i) {
      var prev = i > 0 ? list[i - 1] : null;
      var next = i < list.length - 1 ? list[i + 1] : null;
      var learnEnd = addDaysYmd(ch.date, config.learningDays - 1);
      var afterStart = addDaysYmd(ch.date, config.learningDays);
      var afterEnd = next ? addDaysYmd(next.date, -1) : range.end;
      var beforeEnd = addDaysYmd(ch.date, -1);
      var beforeStart = addDaysYmd(ch.date, -config.baselineDays);
      if (prev) {
        var prevClear = addDaysYmd(prev.date, config.learningDays);
        if (prevClear > beforeStart) beforeStart = prevClear;
      }
      var row = {
        campaignId: id, campaignName: camp.name, changeDate: ch.date, changedFields: ch.changedFields,
        strategyType: camp.strategyType, portfolio: camp.portfolio,
        beforeCpa: '', afterCpa: '', cpaMultiple: '', beforeConversions: '', afterConversions: '',
        afterDays: '', costImpact: 0, note: '', tier: '',
      };
      var after = afterEnd >= afterStart ? sumWindow(camp.series, afterStart, afterEnd) : { cost: 0, conversions: 0, days: 0 };
      var afterSpan = afterEnd >= afterStart ? Math.round((Date.parse(afterEnd) - Date.parse(afterStart)) / 86400000) + 1 : 0;
      row.afterDays = afterSpan;
      if (next && afterSpan < config.minAfterDays) {
        row.tier = 'superseded';
        row.note = 'Changed again on ' + next.date + ' before ' + config.minAfterDays + ' settled days had passed; judged with the later change.';
        counts.thin++;
        rows.push(row);
        return;
      }
      if (afterSpan < config.minAfterDays) {
        row.tier = 'too_early';
        row.note = 'Learning window ends ' + learnEnd + '; enough settled days by ' + addDaysYmd(afterStart, config.minAfterDays) + '.';
        counts.tooEarly++;
        rows.push(row);
        return;
      }
      var before = beforeEnd >= beforeStart ? sumWindow(camp.series, beforeStart, beforeEnd) : { cost: 0, conversions: 0, days: 0 };
      row.beforeConversions = round2(before.conversions);
      row.afterConversions = round2(after.conversions);
      if (before.conversions < config.minConversionsPerSide || after.conversions < config.minConversionsPerSide) {
        row.tier = 'thin_data';
        row.note = 'Under ' + config.minConversionsPerSide + ' conversions on one side (' + row.beforeConversions + ' before, ' + row.afterConversions + ' after)' +
          (prev ? '; the before side starts after the previous change\'s learning window.' : '.');
        counts.thin++;
        rows.push(row);
        return;
      }
      var beforeCpa = before.cost / before.conversions;
      var afterCpa = after.cost / after.conversions;
      row.beforeCpa = round2(beforeCpa);
      row.afterCpa = round2(afterCpa);
      row.cpaMultiple = round2(afterCpa / beforeCpa);
      row.costImpact = round2((afterCpa - beforeCpa) * after.conversions);
      if (afterCpa >= beforeCpa * config.worseMultiple) { row.tier = 'worse_after'; counts.worse++; }
      else if (afterCpa <= beforeCpa * config.betterMultiple) { row.tier = 'better_after'; counts.better++; }
      else { row.tier = 'unclear'; counts.unclear++; row.note = 'Cost per conversion moved less than the thresholds.'; }
      rows.push(row);
    });
  });

  var order = { worse_after: 0, better_after: 1, too_early: 2, thin_data: 3, superseded: 4, unclear: 5 };
  rows.sort(function(a, b) {
    return order[a.tier] - order[b.tier] ||
      (a.tier === 'worse_after' ? b.costImpact - a.costImpact : a.tier === 'better_after' ? a.costImpact - b.costImpact : 0) ||
      a.changeDate.localeCompare(b.changeDate) || a.campaignId.localeCompare(b.campaignId);
  });
  var added = 0;
  rows.forEach(function(r) { if (r.tier === 'worse_after') added += r.costImpact; });
  var summary = {
    eventsRead: counts.eventsRead, bidChanges: counts.bidChanges, campaignsChanged: counts.campaignsChanged,
    portfolioCampaigns: counts.portfolioCampaigns, noMetrics: counts.noMetrics,
    worseCount: counts.worse, betterCount: counts.better, unclearCount: counts.unclear,
    tooEarlyCount: counts.tooEarly, thinCount: counts.thin, addedCostOnWorse: round2(added),
  };
  var heartbeat = 'Ran change window ' + range.changeStart + '..' + range.changeEnd + '. ' + summary.eventsRead + ' campaign edits read, ' +
    summary.bidChanges + ' touched bidding across ' + summary.campaignsChanged + ' campaigns: ' +
    summary.worseCount + ' worse after, ' + summary.betterCount + ' better after, ' + summary.unclearCount + ' unclear, ' +
    summary.tooEarlyCount + ' too early to judge, ' + summary.thinCount + ' with too little data or superseded. Read-only: nothing was changed.';
  return { range: range, summary: summary, heartbeat: heartbeat, rows: rows };
}

function formatReportLines(report, maxRows) {
  var lines = ['Bid-strategy change post-mortem (read-only)', report.heartbeat, ''];
  if (!report.summary.bidChanges) {
    lines.push('No bidding-strategy or target edits found in the change history window.');
    return lines;
  }
  report.rows.slice(0, maxRows).forEach(function(r) {
    var head = '[' + r.tier + '] ' + r.campaignName + ' | changed ' + r.changeDate + ' (' + r.changedFields + ')';
    if (r.beforeCpa !== '') {
      head += ' | CPA ' + r.beforeCpa + ' before, ' + r.afterCpa + ' after (' + r.cpaMultiple + 'x), ' +
        r.beforeConversions + ' / ' + r.afterConversions + ' conv, ' + r.afterDays + ' settled days';
      if (r.tier === 'worse_after') head += ', ' + r.costImpact + ' extra cost on the after conversions';
      if (r.tier === 'better_after') head += ', ' + (-r.costImpact) + ' less cost on the after conversions';
    }
    if (r.note) head += ' | ' + r.note;
    lines.push(head);
  });
  if (report.rows.length > maxRows) lines.push('Omitted ' + (report.rows.length - maxRows) + ' lower-priority rows.');
  if (report.summary.portfolioCampaigns) {
    lines.push('', report.summary.portfolioCampaigns + ' campaign(s) use a shared portfolio strategy; edits to the shared strategy itself do not appear in change history against those campaigns.');
  }
  if (report.summary.noMetrics) {
    lines.push('', report.summary.noMetrics + ' change(s) skipped: the campaign returned no daily metrics.');
  }
  lines.push('', FIRST_CHECKS);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    addDaysYmd: addDaysYmd, computeRange: computeRange, mapChangeRow: mapChangeRow, mapDailyRow: mapDailyRow,
    changeQuery: changeQuery, dailyQuery: dailyQuery, extractBidChanges: extractBidChanges,
    buildReport: buildReport, formatReportLines: formatReportLines, CONFIG: CONFIG,
  };
}
