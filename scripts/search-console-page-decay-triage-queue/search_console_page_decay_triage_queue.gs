/**
 * Search Console page-decay triage queue
 * Ockhira Daily Automation Lab - 2026-10-04
 *
 * Compares two pasted Search Console "Pages" exports (a current period and an
 * equally long prior period) and ranks the pages that lost clicks, naming the
 * likeliest cause of each loss: ranking, demand or query coverage, or the
 * click-through rate. It never contacts Search Console and never edits a page.
 *
 * All thresholds live on the Config tab. Nothing here is a magic number.
 */

var TABS = {
  CONFIG: 'Config',
  CURRENT: 'Input_Current',
  PRIOR: 'Input_Prior',
  OUTPUT: 'Output',
  FIXTURES_CURRENT: 'Fixtures_Current',
  FIXTURES_PRIOR: 'Fixtures_Prior'
};

var PAGE_HEADERS = ['Top pages', 'Page', 'Pages', 'URL', 'page'];
var REQUIRED_METRICS = ['Clicks', 'Impressions', 'Position'];

var CONFIG_DEFAULTS = {
  current_period_days: 28,
  prior_period_days: 28,
  min_prior_clicks_per_day: 1,
  min_click_drop_pct: 30,
  min_click_drop_per_day: 0.5,
  position_worse_by: 1.5,
  impressions_drop_pct: 25,
  ctr_drop_pct: 20,
  impressions_stable_pct: 15,
  export_row_cap: 1000,
  max_rows: 3000,
  email_recipient: ''
};

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Page-decay triage')
    .addItem('Triage the Input tabs', 'runTriageOnInput')
    .addItem('Triage the Fixtures tabs', 'runTriageOnFixtures')
    .addToUi();
}

function runTriageOnInput() {
  runTriage_(TABS.CURRENT, TABS.PRIOR);
}

function runTriageOnFixtures() {
  runTriage_(TABS.FIXTURES_CURRENT, TABS.FIXTURES_PRIOR);
}

function runTriage_(currentTab, priorTab) {
  var ss = SpreadsheetApp.getActive();
  var config = readConfig_(ss);
  var current = readTable_(ss, currentTab);
  var prior = readTable_(ss, priorTab);
  var result = triagePages(current, prior, config);
  writeOutput_(ss, result, currentTab + ' vs ' + priorTab);
  if (config.email_recipient) {
    MailApp.sendEmail(
      config.email_recipient,
      'Page-decay triage: ' + result.summary.pages_flagged + ' pages flagged',
      renderTextSummary_(result)
    );
  }
}

/* --------------------------------------------------------------- reading */

function readConfig_(ss) {
  var sheet = ss.getSheetByName(TABS.CONFIG);
  if (!sheet) {
    throw new Error('Missing the ' + TABS.CONFIG + ' tab. Do not run on a modified copy.');
  }
  var values = sheet.getDataRange().getValues();
  var supplied = {};
  for (var i = 1; i < values.length; i++) {
    var key = String(values[i][0]).trim();
    if (key) {
      supplied[key] = values[i][1];
    }
  }
  return normaliseConfig(supplied);
}

function readTable_(ss, tabName) {
  var sheet = ss.getSheetByName(tabName);
  if (!sheet) {
    throw new Error('Missing the ' + tabName + ' tab.');
  }
  var values = sheet.getDataRange().getValues();
  if (values.length < 2) {
    return { headers: values.length ? values[0].map(String) : [], rows: [] };
  }
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var rows = values.slice(1).filter(function (row) {
    return row.join('').trim() !== '';
  });
  return { headers: headers, rows: rows };
}

/* ----------------------------------------------------------- pure engine */

function normaliseConfig(supplied) {
  var config = {};
  Object.keys(CONFIG_DEFAULTS).forEach(function (key) {
    var value = (supplied && supplied[key] !== undefined && supplied[key] !== '')
      ? supplied[key]
      : CONFIG_DEFAULTS[key];
    if (typeof CONFIG_DEFAULTS[key] === 'number') {
      var n = Number(value);
      if (!isFinite(n) || n < 0) {
        throw new Error('Config value ' + key + ' must be a non-negative number.');
      }
      config[key] = n;
    } else {
      config[key] = String(value).trim();
    }
  });
  if (config.current_period_days <= 0 || config.prior_period_days <= 0) {
    throw new Error('Config period lengths must be above zero.');
  }
  return config;
}

function normaliseUrl(raw) {
  var url = String(raw === null || raw === undefined ? '' : raw).trim();
  var hash = url.indexOf('#');
  if (hash >= 0) {
    url = url.slice(0, hash);
  }
  var m = /^(https?:\/\/)([^\/?]+)(.*)$/i.exec(url);
  if (m) {
    url = m[1].toLowerCase() + m[2].toLowerCase() + m[3];
  }
  if (url.length > 1 && url.charAt(url.length - 1) === '/') {
    url = url.slice(0, -1);
  }
  return url;
}

function parseNumber(value, label, rowNumber) {
  var raw = String(value === null || value === undefined ? '' : value).replace(/,/g, '').trim();
  var n = Number(raw);
  if (raw === '' || !isFinite(n)) {
    throw new Error(label + ' on row ' + rowNumber + ' is not a number: "' + raw + '".');
  }
  return n;
}

/** Reads one export into a map of normalised URL to summed metrics. */
function readPeriod(table, which) {
  var headers = table.headers;
  var pageIdx = -1;
  PAGE_HEADERS.forEach(function (h) {
    if (pageIdx < 0 && headers.indexOf(h) >= 0) {
      pageIdx = headers.indexOf(h);
    }
  });
  if (pageIdx < 0) {
    throw new Error(which + ': no page column. Expected one of: ' + PAGE_HEADERS.join(', ') + '.');
  }
  var idx = {};
  REQUIRED_METRICS.forEach(function (name) {
    idx[name] = headers.indexOf(name);
    if (idx[name] < 0) {
      throw new Error(which + ': missing required column "' + name + '".');
    }
  });
  var pages = {};
  var duplicates = 0;
  table.rows.forEach(function (row, i) {
    var url = normaliseUrl(row[pageIdx]);
    if (!url) {
      return;
    }
    var rowNumber = i + 2;
    var clicks = parseNumber(row[idx.Clicks], which + ' Clicks', rowNumber);
    var impressions = parseNumber(row[idx.Impressions], which + ' Impressions', rowNumber);
    var position = parseNumber(String(row[idx.Position]), which + ' Position', rowNumber);
    if (pages[url]) {
      duplicates++;
      var p = pages[url];
      var weight = p.impressions + impressions;
      p.position = weight > 0
        ? (p.position * p.impressions + position * impressions) / weight
        : p.position;
      p.clicks += clicks;
      p.impressions = weight;
    } else {
      pages[url] = { clicks: clicks, impressions: impressions, position: position };
    }
  });
  return { pages: pages, rows: table.rows.length, duplicates: duplicates };
}

function round(n, places) {
  var f = Math.pow(10, places);
  return Math.round(n * f) / f;
}

function pct(from, to) {
  return from === 0 ? null : ((to - from) / from) * 100;
}

function triagePages(currentTable, priorTable, config) {
  var cur = readPeriod(currentTable, 'Current period');
  var pri = readPeriod(priorTable, 'Prior period');
  if (cur.rows > config.max_rows || pri.rows > config.max_rows) {
    throw new Error('A period has more than ' + config.max_rows +
      ' rows. That is above the tested limit; use the Python fallback.');
  }
  var curDays = config.current_period_days;
  var priDays = config.prior_period_days;
  var findings = [];
  var comparable = 0;
  var belowFloor = 0;
  var newPages = 0;

  Object.keys(pri.pages).sort().forEach(function (url) {
    var before = pri.pages[url];
    var after = cur.pages[url] || null;
    var beforePerDay = before.clicks / priDays;
    if (beforePerDay < config.min_prior_clicks_per_day) {
      belowFloor++;
      return;
    }
    comparable++;
    var afterPerDay = after ? after.clicks / curDays : 0;
    var lostPerDay = beforePerDay - afterPerDay;
    var dropPct = ((beforePerDay - afterPerDay) / beforePerDay) * 100;
    if (dropPct < config.min_click_drop_pct || lostPerDay < config.min_click_drop_per_day) {
      return;
    }
    var finding = {
      url: url,
      prior_clicks: before.clicks,
      current_clicks: after ? after.clicks : 0,
      clicks_per_day_prior: round(beforePerDay, 2),
      clicks_per_day_current: round(afterPerDay, 2),
      lost_clicks_per_day: round(lostPerDay, 2),
      click_change_pct: round(-dropPct, 1)
    };
    if (!after) {
      finding.cause = 'absent_from_current_export';
      finding.impressions_change_pct = null;
      finding.position_change = null;
      finding.ctr_change_pct = null;
      finding.next_step = cur.rows >= config.export_row_cap
        ? 'Not in the current export, which hit the row cap. It may sit beyond row ' + config.export_row_cap +
          '. Filter the Search Console report to this URL before concluding anything.'
        : 'Not in the current export at all. Check the URL still returns 200 and was not redirected, noindexed or removed.';
      findings.push(finding);
      return;
    }
    var impPerDayBefore = before.impressions / priDays;
    var impPerDayAfter = after.impressions / curDays;
    var impChange = pct(impPerDayBefore, impPerDayAfter);
    var posChange = round(after.position - before.position, 2);
    var ctrBefore = before.impressions > 0 ? before.clicks / before.impressions : null;
    var ctrAfter = after.impressions > 0 ? after.clicks / after.impressions : null;
    var ctrChange = (ctrBefore && ctrAfter !== null) ? pct(ctrBefore, ctrAfter) : null;
    finding.impressions_change_pct = impChange === null ? null : round(impChange, 1);
    finding.position_change = posChange;
    finding.ctr_change_pct = ctrChange === null ? null : round(ctrChange, 1);

    var impDown = impChange !== null && impChange <= -config.impressions_drop_pct;
    var impStable = impChange !== null && Math.abs(impChange) <= config.impressions_stable_pct;
    var posWorse = posChange >= config.position_worse_by;
    var ctrDown = ctrChange !== null && ctrChange <= -config.ctr_drop_pct;

    if (posWorse) {
      finding.cause = 'ranking_loss';
      finding.next_step = 'Average position worsened by ' + posChange + '. Check the page\'s main queries for a new competitor, a changed intent or a technical change since the prior period.';
    } else if (impDown && !posWorse) {
      finding.cause = 'demand_or_coverage_loss';
      finding.next_step = 'Impressions fell without a position loss. Either searches fell (check seasonality against the same weeks last year) or the page lost queries it used to appear for. Compare its top queries across the two periods.';
    } else if (ctrDown && impStable) {
      finding.cause = 'click_through_loss';
      finding.next_step = 'Impressions held but fewer people clicked. Check the live result for a changed title link, a new SERP feature or an AI answer above it, then consider a sharper title and description.';
    } else {
      finding.cause = 'mixed_or_unclear';
      finding.next_step = 'More than one signal moved, or none passed its threshold. Open the page in Search Console and compare its queries across the two periods before acting.';
    }
    findings.push(finding);
  });

  Object.keys(cur.pages).forEach(function (url) {
    if (!pri.pages[url]) {
      newPages++;
    }
  });

  findings.sort(function (a, b) {
    if (b.lost_clicks_per_day !== a.lost_clicks_per_day) {
      return b.lost_clicks_per_day - a.lost_clicks_per_day;
    }
    return a.url < b.url ? -1 : (a.url > b.url ? 1 : 0);
  });
  findings.forEach(function (f, i) { f.rank = i + 1; });

  var byCause = {};
  findings.forEach(function (f) {
    byCause[f.cause] = (byCause[f.cause] || 0) + 1;
  });
  var warnings = [];
  if (cur.rows >= config.export_row_cap || pri.rows >= config.export_row_cap) {
    warnings.push('An export has ' + config.export_row_cap + ' or more rows, the Search Console interface export cap. Pages beyond the cap are invisible to this check.');
  }
  if (curDays !== priDays) {
    warnings.push('The two periods differ in length. Clicks are compared per day, but seasonality is likelier to distort the result.');
  }
  if (cur.duplicates || pri.duplicates) {
    warnings.push('Some URLs differed only by case, trailing slash or fragment and were merged (' + (cur.duplicates + pri.duplicates) + ' rows).');
  }
  return {
    summary: {
      pages_current: Object.keys(cur.pages).length,
      pages_prior: Object.keys(pri.pages).length,
      pages_compared: comparable,
      pages_below_click_floor: belowFloor,
      pages_new_in_current: newPages,
      pages_flagged: findings.length,
      lost_clicks_per_day_total: round(findings.reduce(function (s, f) { return s + f.lost_clicks_per_day; }, 0), 2),
      by_cause: byCause,
      warnings: warnings
    },
    findings: findings
  };
}

/* --------------------------------------------------------------- writing */

var OUTPUT_HEADERS = [
  'Rank', 'Page', 'Clicks/day before', 'Clicks/day now', 'Lost clicks/day', 'Click change %',
  'Impressions change %', 'Position change', 'CTR change %', 'Likeliest cause', 'Next step'
];

function writeOutput_(ss, result, sourceLabel) {
  var sheet = ss.getSheetByName(TABS.OUTPUT);
  if (!sheet) {
    throw new Error('Missing the ' + TABS.OUTPUT + ' tab.');
  }
  sheet.clear();
  var s = result.summary;
  var causes = Object.keys(s.by_cause).sort().map(function (k) { return k + ': ' + s.by_cause[k]; }).join(', ');
  var header = [
    ['Page-decay triage', 'source: ' + sourceLabel],
    ['Pages compared', s.pages_compared],
    ['Pages below the click floor, skipped', s.pages_below_click_floor],
    ['Pages new in the current period', s.pages_new_in_current],
    ['Pages flagged', s.pages_flagged],
    ['Lost clicks per day across flagged pages', s.lost_clicks_per_day_total],
    ['Flagged by cause', causes || 'none'],
    ['Warnings', s.warnings.join(' | ') || 'none'],
    ['', '']
  ];
  sheet.getRange(1, 1, header.length, 2).setValues(header);
  var startRow = header.length + 1;
  sheet.getRange(startRow, 1, 1, OUTPUT_HEADERS.length).setValues([OUTPUT_HEADERS]);
  if (!result.findings.length) {
    sheet.getRange(startRow + 1, 1, 1, 2)
      .setValues([['', 'No page crossed the thresholds. The triage ran and compared ' + s.pages_compared + ' pages.']]);
    return;
  }
  var body = result.findings.map(function (f) {
    return [f.rank, f.url, f.clicks_per_day_prior, f.clicks_per_day_current, f.lost_clicks_per_day,
      f.click_change_pct, f.impressions_change_pct, f.position_change, f.ctr_change_pct, f.cause, f.next_step];
  });
  sheet.getRange(startRow + 1, 1, body.length, OUTPUT_HEADERS.length).setValues(body);
}

function renderTextSummary_(result) {
  var s = result.summary;
  var lines = [
    'Page-decay triage',
    'Pages compared: ' + s.pages_compared,
    'Pages flagged: ' + s.pages_flagged,
    'Lost clicks per day across flagged pages: ' + s.lost_clicks_per_day_total,
    ''
  ];
  result.findings.slice(0, 25).forEach(function (f) {
    lines.push('#' + f.rank + ' ' + f.url + ' [' + f.cause + '] ' + f.lost_clicks_per_day + ' clicks/day lost');
  });
  if (result.findings.length > 25) {
    lines.push('... and ' + (result.findings.length - 25) + ' more in the Output tab.');
  }
  return lines.join('\n');
}

if (typeof module !== 'undefined') {
  module.exports = {
    triagePages: triagePages,
    normaliseConfig: normaliseConfig,
    normaliseUrl: normaliseUrl,
    CONFIG_DEFAULTS: CONFIG_DEFAULTS,
    OUTPUT_HEADERS: OUTPUT_HEADERS
  };
}
