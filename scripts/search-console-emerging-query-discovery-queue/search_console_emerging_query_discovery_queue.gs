/**
 * Search Console emerging-query discovery queue
 * Ockhira Daily Automation Lab - 2026-10-31
 *
 * Compares two pasted Search Console "Queries" exports (a current period and an
 * equally long prior period) and lists the queries that are new this period or
 * whose impressions have sharply risen, with one next step for each. It never
 * contacts Search Console and never edits a page.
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

var QUERY_HEADERS = ['Top queries', 'Query', 'Queries', 'query'];
var REQUIRED_METRICS = ['Clicks', 'Impressions', 'Position'];

var CONFIG_DEFAULTS = {
  current_period_days: 28,
  prior_period_days: 28,
  min_new_impressions_per_day: 0.5,
  min_rising_impressions_per_day: 1,
  min_prior_impressions_per_day: 0.5,
  rising_growth_pct: 100,
  ranking_position_max: 10,
  brand_terms: '',
  export_row_cap: 1000,
  max_rows: 3000,
  max_output_rows: 100,
  email_recipient: ''
};

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Emerging queries')
    .addItem('Find emerging queries in the Input tabs', 'runDiscoveryOnInput')
    .addItem('Find emerging queries in the Fixtures tabs', 'runDiscoveryOnFixtures')
    .addToUi();
}

function runDiscoveryOnInput() {
  runDiscovery_(TABS.CURRENT, TABS.PRIOR);
}

function runDiscoveryOnFixtures() {
  runDiscovery_(TABS.FIXTURES_CURRENT, TABS.FIXTURES_PRIOR);
}

function runDiscovery_(currentTab, priorTab) {
  var ss = SpreadsheetApp.getActive();
  var config = readConfig_(ss);
  var current = readTable_(ss, currentTab);
  var prior = readTable_(ss, priorTab);
  var result = findEmergingQueries(current, prior, config);
  writeOutput_(ss, result, currentTab + ' vs ' + priorTab, config);
  if (config.email_recipient) {
    MailApp.sendEmail(
      config.email_recipient,
      'Emerging queries: ' + result.summary.queries_flagged + ' flagged',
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

function normaliseQuery(raw) {
  return String(raw === null || raw === undefined ? '' : raw)
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

function parseNumber(value, label, rowNumber) {
  var raw = String(value === null || value === undefined ? '' : value).replace(/,/g, '').trim();
  var n = Number(raw);
  if (raw === '' || !isFinite(n)) {
    throw new Error(label + ' on row ' + rowNumber + ' is not a number: "' + raw + '".');
  }
  return n;
}

function round(n, places) {
  var f = Math.pow(10, places);
  return Math.round(n * f) / f;
}

/** Reads one export into a map of normalised query to summed metrics. */
function readPeriod(table, which) {
  var headers = table.headers;
  var qIdx = -1;
  QUERY_HEADERS.forEach(function (h) {
    if (qIdx < 0 && headers.indexOf(h) >= 0) {
      qIdx = headers.indexOf(h);
    }
  });
  if (qIdx < 0) {
    throw new Error(which + ': no query column. Expected one of: ' + QUERY_HEADERS.join(', ') + '.');
  }
  var idx = {};
  REQUIRED_METRICS.forEach(function (name) {
    idx[name] = headers.indexOf(name);
    if (idx[name] < 0) {
      throw new Error(which + ': missing required column "' + name + '".');
    }
  });
  var queries = {};
  var duplicates = 0;
  table.rows.forEach(function (row, i) {
    var q = normaliseQuery(row[qIdx]);
    if (!q) {
      return;
    }
    var rowNumber = i + 2;
    var clicks = parseNumber(row[idx.Clicks], which + ' Clicks', rowNumber);
    var impressions = parseNumber(row[idx.Impressions], which + ' Impressions', rowNumber);
    var position = parseNumber(row[idx.Position], which + ' Position', rowNumber);
    if (queries[q]) {
      duplicates++;
      var p = queries[q];
      var weight = p.impressions + impressions;
      p.position = weight > 0
        ? (p.position * p.impressions + position * impressions) / weight
        : p.position;
      p.clicks += clicks;
      p.impressions = weight;
    } else {
      queries[q] = { clicks: clicks, impressions: impressions, position: position };
    }
  });
  return { queries: queries, rows: table.rows.length, duplicates: duplicates };
}

function brandList(config) {
  return config.brand_terms.split(',')
    .map(function (t) { return normaliseQuery(t); })
    .filter(function (t) { return t !== ''; });
}

function nextStep(now, config) {
  if (now.clicks > 0) {
    return {
      action: 'earning_clicks',
      next_step: 'Already earning clicks. Find the page it lands on, check the page answers the query directly, and add the query to a watch list.'
    };
  }
  if (now.position <= config.ranking_position_max) {
    return {
      action: 'visible_no_clicks',
      next_step: 'Average position ' + round(now.position, 1) + ' with no clicks. Search the query yourself: check whether the result matches what people want and whether the title and description answer it.'
    };
  }
  return {
    action: 'deep_gap',
    next_step: 'Average position ' + round(now.position, 1) + ', beyond page one. Decide whether an existing page can be extended to cover it or whether it needs its own page.'
  };
}

function findEmergingQueries(currentTable, priorTable, config) {
  var cur = readPeriod(currentTable, 'Current period');
  var pri = readPeriod(priorTable, 'Prior period');
  if (cur.rows > config.max_rows || pri.rows > config.max_rows) {
    throw new Error('A period has more than ' + config.max_rows +
      ' rows. That is above the tested limit; use the Python fallback.');
  }
  var curDays = config.current_period_days;
  var priDays = config.prior_period_days;
  var brands = brandList(config);
  var priorCapped = pri.rows >= config.export_row_cap;
  var findings = [];
  var skippedBrand = 0;
  var belowFloor = 0;
  var thinBaseline = 0;

  Object.keys(cur.queries).sort().forEach(function (q) {
    var now = cur.queries[q];
    var before = pri.queries[q] || null;
    var nowPerDay = now.impressions / curDays;
    var isBrand = brands.some(function (b) { return q.indexOf(b) >= 0; });
    var kind = null;
    var priorPerDay = 0;

    if (!before) {
      if (nowPerDay < config.min_new_impressions_per_day) {
        belowFloor++;
        return;
      }
      kind = priorCapped ? 'new_unconfirmed' : 'new';
    } else {
      priorPerDay = before.impressions / priDays;
      if (nowPerDay < config.min_rising_impressions_per_day) {
        return;
      }
      if (priorPerDay < config.min_prior_impressions_per_day) {
        thinBaseline++;
        return;
      }
      var growth = ((nowPerDay - priorPerDay) / priorPerDay) * 100;
      if (growth < config.rising_growth_pct) {
        return;
      }
      kind = 'rising';
    }
    if (isBrand) {
      skippedBrand++;
      return;
    }
    var step = nextStep(now, config);
    findings.push({
      query: q,
      kind: kind,
      impressions_per_day_prior: round(priorPerDay, 2),
      impressions_per_day_current: round(nowPerDay, 2),
      added_impressions_per_day: round(nowPerDay - priorPerDay, 2),
      growth_pct: before ? round(((nowPerDay - priorPerDay) / priorPerDay) * 100, 1) : null,
      clicks_current: now.clicks,
      position_current: round(now.position, 1),
      position_prior: before ? round(before.position, 1) : null,
      action: step.action,
      next_step: step.next_step
    });
  });

  var gone = Object.keys(pri.queries).filter(function (q) { return !cur.queries[q]; }).length;

  findings.sort(function (a, b) {
    if (b.added_impressions_per_day !== a.added_impressions_per_day) {
      return b.added_impressions_per_day - a.added_impressions_per_day;
    }
    return a.query < b.query ? -1 : (a.query > b.query ? 1 : 0);
  });
  findings.forEach(function (f, i) { f.rank = i + 1; });

  var byKind = {};
  var byAction = {};
  findings.forEach(function (f) {
    byKind[f.kind] = (byKind[f.kind] || 0) + 1;
    byAction[f.action] = (byAction[f.action] || 0) + 1;
  });
  var warnings = [];
  if (priorCapped) {
    warnings.push('The prior export has ' + config.export_row_cap + ' or more rows, the Search Console interface export cap. A query missing from it may simply have been below the cap, so "new" rows are marked new_unconfirmed.');
  }
  if (cur.rows >= config.export_row_cap) {
    warnings.push('The current export has ' + config.export_row_cap + ' or more rows, the interface export cap. Newer, lower-volume queries are the likeliest to sit beyond it and be missed.');
  }
  if (curDays !== priDays) {
    warnings.push('The two periods differ in length. Impressions are compared per day, but seasonality is likelier to distort the result.');
  }
  if (cur.duplicates || pri.duplicates) {
    warnings.push('Some queries differed only by case or spacing and were merged (' + (cur.duplicates + pri.duplicates) + ' rows).');
  }
  if (findings.length > config.max_output_rows) {
    warnings.push('Output shows the top ' + config.max_output_rows + ' of ' + findings.length + ' flagged queries.');
  }
  return {
    summary: {
      queries_current: Object.keys(cur.queries).length,
      queries_prior: Object.keys(pri.queries).length,
      queries_flagged: findings.length,
      queries_new_below_floor: belowFloor,
      queries_rising_thin_baseline: thinBaseline,
      queries_skipped_brand: skippedBrand,
      queries_gone_from_current: gone,
      by_kind: byKind,
      by_action: byAction,
      warnings: warnings
    },
    findings: findings
  };
}

/* --------------------------------------------------------------- writing */

var OUTPUT_HEADERS = [
  'Rank', 'Query', 'Kind', 'Impressions/day before', 'Impressions/day now', 'Added/day',
  'Growth %', 'Clicks now', 'Position now', 'Position before', 'Action', 'Next step'
];

function countText_(obj) {
  return Object.keys(obj).sort().map(function (k) { return k + ': ' + obj[k]; }).join(', ') || 'none';
}

function writeOutput_(ss, result, sourceLabel, config) {
  var sheet = ss.getSheetByName(TABS.OUTPUT);
  if (!sheet) {
    throw new Error('Missing the ' + TABS.OUTPUT + ' tab.');
  }
  sheet.clear();
  var s = result.summary;
  var header = [
    ['Emerging-query discovery', 'source: ' + sourceLabel],
    ['Queries in current / prior export', s.queries_current + ' / ' + s.queries_prior],
    ['Queries flagged', s.queries_flagged],
    ['Flagged by kind', countText_(s.by_kind)],
    ['Flagged by action', countText_(s.by_action)],
    ['New queries under the impressions floor, skipped', s.queries_new_below_floor],
    ['Rising queries with a thin prior baseline, skipped', s.queries_rising_thin_baseline],
    ['Brand queries skipped', s.queries_skipped_brand],
    ['Queries in the prior export and absent now', s.queries_gone_from_current],
    ['Warnings', s.warnings.join(' | ') || 'none'],
    ['', '']
  ];
  sheet.getRange(1, 1, header.length, 2).setValues(header);
  var startRow = header.length + 1;
  sheet.getRange(startRow, 1, 1, OUTPUT_HEADERS.length).setValues([OUTPUT_HEADERS]);
  if (!result.findings.length) {
    sheet.getRange(startRow + 1, 1, 1, 2)
      .setValues([['', 'No query crossed the thresholds. The check ran and read ' + s.queries_current + ' current queries.']]);
    return;
  }
  var body = result.findings.slice(0, config.max_output_rows).map(function (f) {
    return [f.rank, f.query, f.kind, f.impressions_per_day_prior, f.impressions_per_day_current,
      f.added_impressions_per_day, f.growth_pct, f.clicks_current, f.position_current,
      f.position_prior, f.action, f.next_step];
  });
  sheet.getRange(startRow + 1, 1, body.length, OUTPUT_HEADERS.length).setValues(body);
}

function renderTextSummary_(result) {
  var s = result.summary;
  var lines = [
    'Emerging-query discovery',
    'Queries flagged: ' + s.queries_flagged + ' of ' + s.queries_current + ' in the current export',
    'By kind: ' + countText_(s.by_kind),
    ''
  ];
  result.findings.slice(0, 25).forEach(function (f) {
    lines.push('#' + f.rank + ' ' + f.query + ' [' + f.kind + ', ' + f.action + '] +' + f.added_impressions_per_day + ' impressions/day');
  });
  if (result.findings.length > 25) {
    lines.push('... and ' + (result.findings.length - 25) + ' more in the Output tab.');
  }
  return lines.join('\n');
}

if (typeof module !== 'undefined') {
  module.exports = {
    findEmergingQueries: findEmergingQueries,
    normaliseConfig: normaliseConfig,
    normaliseQuery: normaliseQuery,
    CONFIG_DEFAULTS: CONFIG_DEFAULTS,
    OUTPUT_HEADERS: OUTPUT_HEADERS
  };
}
