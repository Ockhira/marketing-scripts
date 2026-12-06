/**
 * Search Console striking-distance page queue
 * Ockhira Daily Automation Lab - 2026-10-17
 *
 * Reads one pasted Search Console query table (optionally with a page column),
 * finds the queries that rank just below the top results, and ranks the pages
 * that hold them by the clicks at stake. The yardstick is the site's own
 * click-through rate where it already ranks near the top, not an outside
 * benchmark. It never contacts Search Console and never edits a page.
 *
 * All thresholds live on the Config tab. Nothing here is a magic number.
 */

var TABS = {
  CONFIG: 'Config',
  INPUT: 'Input',
  OUTPUT: 'Output',
  FIXTURES: 'Fixtures'
};

var QUERY_HEADERS = ['Top queries', 'Query', 'Queries', 'query'];
var PAGE_HEADERS = ['Landing Page', 'Top pages', 'Page', 'Pages', 'URL', 'page'];
var REQUIRED_METRICS = ['Clicks', 'Impressions', 'Position'];

var CONFIG_DEFAULTS = {
  band_min_position: 8,
  band_max_position: 20,
  page_one_last_position: 10,
  min_impressions: 100,
  baseline_max_position: 5,
  min_baseline_impressions: 2000,
  split_min_share_pct: 20,
  top_queries_shown: 3,
  brand_terms: '',
  export_row_cap: 1000,
  max_rows: 5000,
  email_recipient: ''
};

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Striking-distance queue')
    .addItem('Build the queue from the Input tab', 'runQueueOnInput')
    .addItem('Build the queue from the Fixtures tab', 'runQueueOnFixtures')
    .addToUi();
}

function runQueueOnInput() {
  runQueue_(TABS.INPUT);
}

function runQueueOnFixtures() {
  runQueue_(TABS.FIXTURES);
}

function runQueue_(inputTab) {
  var ss = SpreadsheetApp.getActive();
  var config = readConfig_(ss);
  var table = readTable_(ss, inputTab);
  var result = buildQueue(table, config);
  writeOutput_(ss, result, inputTab);
  if (config.email_recipient) {
    MailApp.sendEmail(
      config.email_recipient,
      'Striking-distance queue: ' + result.summary.rows_in_queue + ' rows',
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
  if (config.band_min_position >= config.band_max_position) {
    throw new Error('Config band_min_position must be below band_max_position.');
  }
  if (config.baseline_max_position >= config.band_min_position) {
    throw new Error('Config baseline_max_position must be below band_min_position.');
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

function normaliseQuery(raw) {
  return String(raw === null || raw === undefined ? '' : raw).trim().replace(/\s+/g, ' ').toLowerCase();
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

function findColumn(headers, names) {
  for (var i = 0; i < names.length; i++) {
    if (headers.indexOf(names[i]) >= 0) {
      return headers.indexOf(names[i]);
    }
  }
  return -1;
}

function brandList(config) {
  return config.brand_terms
    .split(',')
    .map(function (t) { return normaliseQuery(t); })
    .filter(function (t) { return t !== ''; });
}

/** Reads the table into merged query/page rows. */
function readRows(table) {
  var headers = table.headers;
  var qIdx = findColumn(headers, QUERY_HEADERS);
  if (qIdx < 0) {
    throw new Error('No query column. Expected one of: ' + QUERY_HEADERS.join(', ') + '.');
  }
  var pIdx = findColumn(headers, PAGE_HEADERS);
  var idx = {};
  REQUIRED_METRICS.forEach(function (name) {
    idx[name] = headers.indexOf(name);
    if (idx[name] < 0) {
      throw new Error('Missing required column "' + name + '".');
    }
  });
  var merged = {};
  var order = [];
  var duplicates = 0;
  table.rows.forEach(function (row, i) {
    var query = normaliseQuery(row[qIdx]);
    if (!query) {
      return;
    }
    var page = pIdx >= 0 ? normaliseUrl(row[pIdx]) : '';
    var rowNumber = i + 2;
    var clicks = parseNumber(row[idx.Clicks], 'Clicks', rowNumber);
    var impressions = parseNumber(row[idx.Impressions], 'Impressions', rowNumber);
    var position = parseNumber(row[idx.Position], 'Position', rowNumber);
    var key = query + '\u0001' + page;
    if (merged[key]) {
      duplicates++;
      var r = merged[key];
      var weight = r.impressions + impressions;
      r.position = weight > 0 ? (r.position * r.impressions + position * impressions) / weight : r.position;
      r.clicks += clicks;
      r.impressions = weight;
    } else {
      merged[key] = { query: query, page: page, clicks: clicks, impressions: impressions, position: position };
      order.push(key);
    }
  });
  return {
    rows: order.map(function (k) { return merged[k]; }),
    hasPage: pIdx >= 0,
    duplicates: duplicates,
    inputRows: table.rows.length
  };
}

function buildQueue(table, config) {
  var parsed = readRows(table);
  if (parsed.inputRows > config.max_rows) {
    throw new Error('The table has more than ' + config.max_rows +
      ' rows. That is above the tested limit; use the Python fallback.');
  }
  var rows = parsed.rows;
  var brands = brandList(config);

  // Baseline: the site's own click-through rate where it already ranks near the top.
  var baseImp = 0;
  var baseClicks = 0;
  rows.forEach(function (r) {
    if (r.position <= config.baseline_max_position) {
      baseImp += r.impressions;
      baseClicks += r.clicks;
    }
  });
  var baselineOk = baseImp >= config.min_baseline_impressions;
  var baselineCtr = baselineOk ? baseClicks / baseImp : null;

  // Pages competing for a query: any other page with a real share of that query's impressions.
  var byQuery = {};
  rows.forEach(function (r) {
    if (!byQuery[r.query]) {
      byQuery[r.query] = { total: 0, pages: [] };
    }
    byQuery[r.query].total += r.impressions;
    byQuery[r.query].pages.push(r);
  });

  var skippedBrand = 0;
  var skippedLowImpressions = 0;
  var inBand = [];
  rows.forEach(function (r) {
    if (r.position < config.band_min_position || r.position > config.band_max_position) {
      return;
    }
    if (brands.some(function (b) { return r.query.indexOf(b) >= 0; })) {
      skippedBrand++;
      return;
    }
    if (r.impressions < config.min_impressions) {
      skippedLowImpressions++;
      return;
    }
    var entry = byQuery[r.query];
    var rivals = entry.pages.filter(function (o) {
      return o !== r && o.page !== r.page && entry.total > 0 &&
        (o.impressions / entry.total) * 100 >= config.split_min_share_pct;
    });
    var gain = baselineCtr === null ? null : Math.max(0, r.impressions * baselineCtr - r.clicks);
    inBand.push({
      query: r.query,
      page: r.page,
      clicks: r.clicks,
      impressions: r.impressions,
      position: round(r.position, 1),
      gain: gain === null ? null : round(gain, 1),
      split_with: rivals.map(function (o) { return o.page; }).sort(),
      zone: r.position <= config.page_one_last_position ? 'bottom_of_page_one' : 'page_two_or_lower'
    });
  });

  function rankValue(e) {
    return e.gain === null ? e.impressions : e.gain;
  }
  function byValueThenName(a, b) {
    if (rankValue(b) !== rankValue(a)) {
      return rankValue(b) - rankValue(a);
    }
    return a.query < b.query ? -1 : (a.query > b.query ? 1 : 0);
  }

  var splitQueries = {};
  inBand.forEach(function (e) {
    if (e.split_with.length) {
      splitQueries[e.query] = true;
    }
  });

  var out = [];
  if (parsed.hasPage) {
    var pages = {};
    inBand.forEach(function (e) {
      if (!pages[e.page]) {
        pages[e.page] = [];
      }
      pages[e.page].push(e);
    });
    Object.keys(pages).forEach(function (url) {
      var list = pages[url].slice().sort(byValueThenName);
      var imp = 0;
      var clk = 0;
      var posWeighted = 0;
      var gainTotal = 0;
      var splitCount = 0;
      var onPageOne = 0;
      list.forEach(function (e) {
        imp += e.impressions;
        clk += e.clicks;
        posWeighted += e.position * e.impressions;
        gainTotal += e.gain === null ? 0 : e.gain;
        if (e.split_with.length) { splitCount++; }
        if (e.zone === 'bottom_of_page_one') { onPageOne++; }
      });
      out.push({
        page: url,
        striking_queries: list.length,
        impressions_in_band: imp,
        clicks_now: clk,
        clicks_at_stake: baselineCtr === null ? null : round(gainTotal, 1),
        average_position: round(posWeighted / imp, 1),
        top_queries: list.slice(0, config.top_queries_shown).map(function (e) {
          return e.query + ' (' + e.position + ')';
        }),
        queries_split_with_another_page: splitCount,
        next_step: nextStepForPage_(list.length, onPageOne, splitCount),
        sort_value: baselineCtr === null ? imp : gainTotal
      });
    });
    out.sort(function (a, b) {
      if (b.sort_value !== a.sort_value) {
        return b.sort_value - a.sort_value;
      }
      return a.page < b.page ? -1 : (a.page > b.page ? 1 : 0);
    });
  } else {
    inBand.sort(byValueThenName).forEach(function (e) {
      out.push({
        page: '(no page column pasted)',
        striking_queries: 1,
        impressions_in_band: e.impressions,
        clicks_now: e.clicks,
        clicks_at_stake: e.gain,
        average_position: e.position,
        top_queries: [e.query + ' (' + e.position + ')'],
        queries_split_with_another_page: 0,
        next_step: 'Find which of your pages holds this query, then decide whether it needs a better answer, a clearer title or more internal links.',
        sort_value: rankValue(e)
      });
    });
  }
  out.forEach(function (r, i) {
    r.rank = i + 1;
    delete r.sort_value;
  });

  var warnings = [];
  if (parsed.inputRows >= config.export_row_cap) {
    warnings.push('The table has ' + config.export_row_cap + ' or more rows, the Search Console interface export cap. Queries beyond the cap are invisible to this check.');
  }
  if (!baselineOk) {
    warnings.push('Only ' + round(baseImp, 0) + ' impressions sit at position ' + config.baseline_max_position +
      ' or better, below the ' + config.min_baseline_impressions + ' needed for a baseline click-through rate. Rows are ranked by impressions and clicks at stake is blank.');
  }
  if (!parsed.hasPage) {
    warnings.push('No page column was pasted, so the queue lists queries, not pages, and cannot see two pages competing for one query.');
  }
  if (parsed.duplicates) {
    warnings.push(parsed.duplicates + ' rows repeated a query and page pair and were merged.');
  }
  return {
    summary: {
      rows_read: parsed.inputRows,
      queries_in_band: inBand.length,
      skipped_brand: skippedBrand,
      skipped_low_impressions: skippedLowImpressions,
      baseline_ctr_pct: baselineCtr === null ? null : round(baselineCtr * 100, 2),
      baseline_impressions: round(baseImp, 0),
      queries_split_across_pages: Object.keys(splitQueries).length,
      rows_in_queue: out.length,
      clicks_at_stake_total: baselineCtr === null ? null : round(inBand.reduce(function (s, e) { return s + e.gain; }, 0), 1),
      warnings: warnings
    },
    queue: out,
    queries: inBand.sort(byValueThenName)
  };
}

function nextStepForPage_(queryCount, onPageOne, splitCount) {
  var parts = [];
  if (splitCount > 0) {
    parts.push(splitCount + ' of its queries are also served by another of your pages: decide which page owns each before editing either.');
  }
  if (onPageOne > 0) {
    parts.push(onPageOne + ' sit at the bottom of page one: check that the title and opening answer match the query\'s wording.');
  }
  if (queryCount - onPageOne > 0) {
    parts.push((queryCount - onPageOne) + ' sit on page two or lower: compare the page against what ranks above it for depth, intent and internal links.');
  }
  return parts.join(' ');
}

/* --------------------------------------------------------------- writing */

var OUTPUT_HEADERS = [
  'Rank', 'Page', 'Striking queries', 'Impressions in band', 'Clicks now', 'Clicks at stake',
  'Average position', 'Top queries (position)', 'Queries shared with another page', 'Next step'
];

function writeOutput_(ss, result, sourceLabel) {
  var sheet = ss.getSheetByName(TABS.OUTPUT);
  if (!sheet) {
    throw new Error('Missing the ' + TABS.OUTPUT + ' tab.');
  }
  sheet.clear();
  var s = result.summary;
  var header = [
    ['Striking-distance queue', 'source: ' + sourceLabel],
    ['Rows read', s.rows_read],
    ['Queries in the position band', s.queries_in_band],
    ['Skipped as branded', s.skipped_brand],
    ['Skipped under the impressions floor', s.skipped_low_impressions],
    ['Baseline CTR % (own top positions)', s.baseline_ctr_pct === null ? 'not available' : s.baseline_ctr_pct],
    ['Queries served by more than one of your pages', s.queries_split_across_pages],
    ['Clicks at stake across the queue', s.clicks_at_stake_total === null ? 'not available' : s.clicks_at_stake_total],
    ['Warnings', s.warnings.join(' | ') || 'none'],
    ['', '']
  ];
  sheet.getRange(1, 1, header.length, 2).setValues(header);
  var startRow = header.length + 1;
  sheet.getRange(startRow, 1, 1, OUTPUT_HEADERS.length).setValues([OUTPUT_HEADERS]);
  if (!result.queue.length) {
    sheet.getRange(startRow + 1, 1, 1, 2)
      .setValues([['', 'No query crossed the thresholds. The queue ran and read ' + s.rows_read + ' rows.']]);
    return;
  }
  var body = result.queue.map(function (r) {
    return [r.rank, r.page, r.striking_queries, r.impressions_in_band, r.clicks_now,
      r.clicks_at_stake === null ? '' : r.clicks_at_stake, r.average_position,
      r.top_queries.join('; '), r.queries_split_with_another_page, r.next_step];
  });
  sheet.getRange(startRow + 1, 1, body.length, OUTPUT_HEADERS.length).setValues(body);
}

function renderTextSummary_(result) {
  var s = result.summary;
  var lines = [
    'Striking-distance queue',
    'Queries in the band: ' + s.queries_in_band,
    'Rows in the queue: ' + s.rows_in_queue,
    ''
  ];
  result.queue.slice(0, 25).forEach(function (r) {
    lines.push('#' + r.rank + ' ' + r.page + ' - ' + r.striking_queries + ' queries, clicks at stake ' +
      (r.clicks_at_stake === null ? 'n/a' : r.clicks_at_stake));
  });
  if (result.queue.length > 25) {
    lines.push('... and ' + (result.queue.length - 25) + ' more in the Output tab.');
  }
  return lines.join('\n');
}

if (typeof module !== 'undefined') {
  module.exports = {
    buildQueue: buildQueue,
    normaliseConfig: normaliseConfig,
    normaliseUrl: normaliseUrl,
    CONFIG_DEFAULTS: CONFIG_DEFAULTS,
    OUTPUT_HEADERS: OUTPUT_HEADERS
  };
}
