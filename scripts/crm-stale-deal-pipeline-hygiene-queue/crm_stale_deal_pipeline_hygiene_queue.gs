/**
 * Stale-deal pipeline hygiene queue
 * Ockhira Daily Automation Lab - 2026-12-12
 *
 * Reads one pasted CRM deal export (HubSpot headers by default) and lists the
 * open deals that make the pipeline number lie: close date already passed,
 * stuck in one stage past that stage's limit, or no next step booked and no
 * recent activity. Each listed deal lands in one bucket with every reason it
 * carries, ranked by the amount at stake, with a per-owner roll-up.
 *
 * It never contacts the CRM and never changes a deal. It reports; the deal
 * owner closes, re-dates or books the next step.
 * All thresholds and options live on the Config tab.
 */

var TABS = {
  CONFIG: 'Config',
  INPUT: 'Input',
  OUTPUT: 'Output',
  FIXTURES: 'Fixtures'
};

var COLUMN_ALIASES = {
  id: ['Record ID', 'Deal ID', 'ID', 'hs_object_id'],
  name: ['Deal Name', 'Deal name', 'dealname'],
  pipeline: ['Pipeline', 'pipeline'],
  stage: ['Deal Stage', 'Deal stage', 'dealstage'],
  amount: ['Amount', 'amount'],
  close_date: ['Close Date', 'Close date', 'closedate'],
  owner: ['Deal owner', 'Deal Owner', 'hubspot_owner_id'],
  create_date: ['Create Date', 'Create date', 'createdate'],
  last_activity: ['Last Activity Date', 'Last activity date', 'notes_last_updated'],
  next_activity: ['Next Activity Date', 'Next activity date', 'notes_next_activity_date'],
  stage_entered: ['Date entered current stage', 'Date Entered Current Stage', 'hs_v2_date_entered_current_stage'],
  closed_won: ['Is Closed Won', 'Is closed won', 'hs_is_closed_won'],
  closed_lost: ['Is closed lost', 'Is Closed Lost', 'hs_is_closed_lost']
};

var CONFIG_DEFAULTS = {
  as_of: '',
  closed_stages: 'Closed won|Closed lost',
  stage_limits: 'Appointment scheduled=14|Qualified to buy=21|Presentation scheduled=21|Decision maker bought-in=30|Contract sent=14',
  default_stage_limit_days: 30,
  close_date_grace_days: 0,
  abandoned_after_days: 60,
  quiet_days: 21,
  slash_date_order: 'MDY',
  max_rows: 20000,
  max_output_rows: 500,
  email_recipient: ''
};

var BUCKETS = ['close_or_requalify', 'past_close_date', 'stuck_in_stage', 'no_next_step', 'incomplete'];
var MS_PER_DAY = 86400000;

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Stale-deal queue')
    .addItem('Review the Input tab', 'runQueueOnInput')
    .addItem('Review the Fixtures tab', 'runQueueOnFixtures')
    .addToUi();
}

function runQueueOnInput() {
  runQueue_(TABS.INPUT);
}

function runQueueOnFixtures() {
  runQueue_(TABS.FIXTURES);
}

function runQueue_(tabName) {
  var ss = SpreadsheetApp.getActive();
  var tz = ss.getSpreadsheetTimeZone();
  var supplied = readConfig_(ss, tz);
  if (!supplied.as_of) {
    supplied.as_of = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
    supplied.as_of_from_clock = true;
  }
  var config = normaliseConfig(supplied);
  var table = readTable_(ss, tabName, tz);
  var result = buildQueue(table, config);
  writeOutput_(ss, result, tabName, config);
  if (config.email_recipient) {
    var s = result.summary;
    MailApp.sendEmail(
      config.email_recipient,
      'Stale-deal queue: ' + s.flagged_deals + ' of ' + s.open_deals + ' open deals to review (' + s.flagged_amount + ' at stake)',
      renderTextSummary_(result)
    );
  }
}

/* --------------------------------------------------------------- reading */

function cellToText_(value, tz) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, tz, 'yyyy-MM-dd');
  }
  return value === null || value === undefined ? '' : String(value);
}

function readConfig_(ss, tz) {
  var sheet = ss.getSheetByName(TABS.CONFIG);
  if (!sheet) {
    throw new Error('Missing the ' + TABS.CONFIG + ' tab. Do not run on a modified copy.');
  }
  var values = sheet.getDataRange().getValues();
  var supplied = {};
  for (var i = 1; i < values.length; i++) {
    var key = String(values[i][0]).trim();
    if (key) {
      supplied[key] = cellToText_(values[i][1], tz);
    }
  }
  return supplied;
}

function readTable_(ss, tabName, tz) {
  var sheet = ss.getSheetByName(tabName);
  if (!sheet) {
    throw new Error('Missing the ' + tabName + ' tab.');
  }
  var values = sheet.getDataRange().getValues();
  if (values.length < 1) {
    return { headers: [], rows: [] };
  }
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var rows = values.slice(1)
    .map(function (row) { return row.map(function (c) { return cellToText_(c, tz); }); })
    .filter(function (row) { return row.join('').trim() !== ''; });
  return { headers: headers, rows: rows };
}

/* ----------------------------------------------------------- pure engine */

function norm(raw) {
  return String(raw === null || raw === undefined ? '' : raw).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Yes/true/1 is true; blank, no, false, 0 is false; anything else is null. */
function parseFlag(raw) {
  var n = norm(raw);
  if (n === '' || n === 'false' || n === 'no' || n === '0' || n === 'n') {
    return false;
  }
  if (n === 'true' || n === 'yes' || n === '1' || n === 'y') {
    return true;
  }
  return null;
}

function utcDay_(y, mo, d) {
  var ms = Date.UTC(y, mo - 1, d);
  var check = new Date(ms);
  if (mo < 1 || mo > 12 || check.getUTCDate() !== d || check.getUTCMonth() !== mo - 1) {
    return NaN;
  }
  return ms;
}

/**
 * Returns a UTC midnight in ms, null for blank, or NaN for a value it cannot read.
 * Accepts 2026-12-01, 2026-12-01 10:15 and 2026-12-01T10:15:00Z (the time is
 * ignored), and 12/01/2026 read in the configured slash order (MDY or DMY).
 */
function parseDate(raw, slashOrder) {
  var text = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!text) {
    return null;
  }
  var m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/.exec(text);
  if (m) {
    return utcDay_(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,].*)?$/.exec(text);
  if (m) {
    var a = Number(m[1]);
    var b = Number(m[2]);
    return slashOrder === 'DMY' ? utcDay_(Number(m[3]), b, a) : utcDay_(Number(m[3]), a, b);
  }
  return NaN;
}

/** Returns a number, null for blank, or NaN. Strips currency symbols, spaces and thousands commas. */
function parseAmount(raw) {
  var text = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!text) {
    return null;
  }
  var cleaned = text.replace(/[\s,]/g, '').replace(/^[^0-9.\-]+/, '').replace(/[^0-9.]+$/, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) {
    return NaN;
  }
  return Number(cleaned);
}

function formatDate(ms) {
  return ms === null || ms === undefined ? '' : new Date(ms).toISOString().slice(0, 10);
}

function parseStageLimits(text) {
  var limits = {};
  String(text || '').split('|').forEach(function (part) {
    var p = part.trim();
    if (!p) {
      return;
    }
    var eq = p.lastIndexOf('=');
    var days = eq > 0 ? Number(p.slice(eq + 1).trim()) : NaN;
    if (eq <= 0 || !isFinite(days) || days < 0) {
      throw new Error('Config stage_limits entry "' + p + '" must look like Stage name=14.');
    }
    limits[norm(p.slice(0, eq))] = days;
  });
  return limits;
}

function normaliseConfig(supplied) {
  var config = {};
  Object.keys(CONFIG_DEFAULTS).forEach(function (key) {
    var value = (supplied && supplied[key] !== undefined && supplied[key] !== null && String(supplied[key]).trim() !== '')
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
  if (config.max_rows <= 0 || config.max_output_rows <= 0) {
    throw new Error('Config max_rows and max_output_rows must be above zero.');
  }
  if (config.quiet_days <= 0) {
    throw new Error('Config quiet_days must be above zero.');
  }
  config.slash_date_order = config.slash_date_order.toUpperCase();
  if (config.slash_date_order !== 'MDY' && config.slash_date_order !== 'DMY') {
    throw new Error('Config slash_date_order must be MDY or DMY.');
  }
  config.as_of_from_clock = !!(supplied && supplied.as_of_from_clock);
  if (!config.as_of) {
    throw new Error('No as_of date. Set as_of on the Config tab, or run from the sheet menu.');
  }
  config.as_of_ms = parseDate(config.as_of, 'MDY');
  if (config.as_of_ms === null || isNaN(config.as_of_ms) || !/^\d{4}-/.test(config.as_of)) {
    throw new Error('Config as_of must be a date like 2026-12-12.');
  }
  config.closed_stage_set = {};
  config.closed_stages.split('|').forEach(function (s) {
    if (norm(s)) {
      config.closed_stage_set[norm(s)] = true;
    }
  });
  config.stage_limit_map = parseStageLimits(config.stage_limits);
  return config;
}

function findColumns(headers) {
  var idx = {};
  Object.keys(COLUMN_ALIASES).forEach(function (key) {
    idx[key] = -1;
    COLUMN_ALIASES[key].forEach(function (alias) {
      if (idx[key] < 0 && headers.indexOf(alias) >= 0) {
        idx[key] = headers.indexOf(alias);
      }
    });
  });
  if (idx.stage < 0) {
    throw new Error('No deal stage column. Expected one of: ' + COLUMN_ALIASES.stage.join(', ') + '.');
  }
  if (idx.close_date < 0) {
    throw new Error('No close date column. Expected one of: ' + COLUMN_ALIASES.close_date.join(', ') + '.');
  }
  return idx;
}

function cell(row, i) {
  return i < 0 ? '' : String(row[i] === null || row[i] === undefined ? '' : row[i]).trim();
}

function daysBetween(fromMs, toMs) {
  return Math.round((toMs - fromMs) / MS_PER_DAY);
}

function nextStepFor(f) {
  var booked = f.next_activity_date ? ' A step is booked for ' + f.next_activity_date + '.' : '';
  switch (f.bucket) {
    case 'close_or_requalify':
      return 'Close date passed ' + f.days_past_close + ' days ago and nothing has happened for ' +
        (f.days_since_activity === null ? 'as long as the export shows' : f.days_since_activity + ' days') +
        '. Ask the owner to close it as lost or re-qualify it with a new close date this week.';
    case 'past_close_date':
      return 'Close date passed ' + f.days_past_close + ' days ago.' + booked +
        ' Ask the owner for a real close date, or close it if the buyer has gone.';
    case 'stuck_in_stage':
      return f.days_in_stage + ' days in ' + f.stage + ' against a limit of ' + f.stage_limit_days + '.' + booked +
        ' Ask what moves it to the next stage, or move it back.';
    case 'no_next_step':
      return 'No next activity booked and no activity for ' +
        (f.days_since_activity === null ? 'as long as the export shows' : f.days_since_activity + ' days') +
        '. Book the next step or say why it is waiting.';
    case 'incomplete':
      return 'Missing ' + f.reasons.map(function (r) { return r.replace('_missing', '').replace('_', ' '); }).join(' and ') +
        '. Fill it in so the deal counts properly in the pipeline.';
    default:
      return '';
  }
}

function compareFindings_(a, b) {
  var pa = BUCKETS.indexOf(a.bucket);
  var pb = BUCKETS.indexOf(b.bucket);
  if (pa !== pb) {
    return pa - pb;
  }
  var aa = a.amount === null ? -1 : a.amount;
  var ab = b.amount === null ? -1 : b.amount;
  if (aa !== ab) {
    return ab - aa;
  }
  var da = a.days_past_close === null ? -1 : a.days_past_close;
  var db = b.days_past_close === null ? -1 : b.days_past_close;
  if (da !== db) {
    return db - da;
  }
  return a.record_id < b.record_id ? -1 : (a.record_id > b.record_id ? 1 : 0);
}

function round2_(n) {
  return Math.round(n * 100) / 100;
}

function buildQueue(table, config) {
  var idx = findColumns(table.headers);
  if (table.rows.length > config.max_rows) {
    throw new Error('The export has ' + table.rows.length + ' rows, more than the ' + config.max_rows +
      ' this template is tested to. Export open deals only, or split the export by pipeline.');
  }
  var counts = { rows_read: table.rows.length, closed_skipped: 0, open_deals: 0, healthy_deals: 0, data_issues: 0 };
  var openAmount = 0;
  var findings = [];
  var issues = [];
  var seen = {};
  var owners = {};
  var unknownStages = {};
  var asOf = config.as_of_ms;
  var order = config.slash_date_order;

  table.rows.forEach(function (row, i) {
    var rowNumber = i + 2;
    var id = cell(row, idx.id) || ('row ' + rowNumber);
    function issue(reason) {
      counts.data_issues++;
      issues.push({ record_id: id, row: rowNumber, reason: reason });
    }
    if (idx.id >= 0 && cell(row, idx.id)) {
      if (seen[id]) {
        issue('Record ID appears more than once; only the first row was reviewed.');
        return;
      }
      seen[id] = true;
    }
    var stage = cell(row, idx.stage);
    if (!stage) {
      issue('Deal stage is empty.');
      return;
    }
    var won = parseFlag(cell(row, idx.closed_won));
    var lost = parseFlag(cell(row, idx.closed_lost));
    if (won === null || lost === null) {
      issue('Is closed won / Is closed lost is unreadable ("' + (won === null ? cell(row, idx.closed_won) : cell(row, idx.closed_lost)) + '").');
      return;
    }
    if (config.closed_stage_set[norm(stage)] || won || lost) {
      counts.closed_skipped++;
      return;
    }
    var dates = {};
    var bad = '';
    ['close_date', 'last_activity', 'next_activity', 'stage_entered', 'create_date'].forEach(function (key) {
      var v = parseDate(cell(row, idx[key]), order);
      if (typeof v === 'number' && isNaN(v) && !bad) {
        bad = key.replace('_', ' ') + ' is unreadable ("' + cell(row, idx[key]) + '").';
      }
      dates[key] = v;
    });
    if (bad) {
      issue(bad.charAt(0).toUpperCase() + bad.slice(1));
      return;
    }
    var amount = idx.amount < 0 ? null : parseAmount(cell(row, idx.amount));
    if (typeof amount === 'number' && isNaN(amount)) {
      issue('Amount is unreadable ("' + cell(row, idx.amount) + '").');
      return;
    }

    counts.open_deals++;
    openAmount += amount || 0;
    var ownerName = cell(row, idx.owner) || '(no owner)';
    if (!owners[ownerName]) {
      owners[ownerName] = { owner: ownerName, open_deals: 0, open_amount: 0, flagged_deals: 0, flagged_amount: 0 };
    }
    owners[ownerName].open_deals++;
    owners[ownerName].open_amount += amount || 0;

    var reasons = [];
    var daysPastClose = null;
    if (dates.close_date === null) {
      reasons.push('close_date_missing');
    } else {
      var past = daysBetween(dates.close_date, asOf);
      if (past > config.close_date_grace_days) {
        daysPastClose = past;
        reasons.push('close_date_passed');
      }
    }
    var daysInStage = null;
    var limit = null;
    if (dates.stage_entered !== null) {
      daysInStage = Math.max(0, daysBetween(dates.stage_entered, asOf));
      var key = norm(stage);
      if (config.stage_limit_map[key] !== undefined) {
        limit = config.stage_limit_map[key];
      } else {
        limit = config.default_stage_limit_days;
        unknownStages[stage] = true;
      }
      if (limit > 0 && daysInStage > limit) {
        reasons.push('stuck_in_stage');
      }
    }
    var daysSinceActivity = dates.last_activity === null ? null : Math.max(0, daysBetween(dates.last_activity, asOf));
    var futureStep = dates.next_activity !== null && dates.next_activity >= asOf;
    var quiet = daysSinceActivity === null || daysSinceActivity > config.quiet_days;
    if (idx.next_activity >= 0 && !futureStep && quiet) {
      reasons.push('no_next_step');
    }
    if (idx.amount >= 0 && amount === null) {
      reasons.push('amount_missing');
    }
    if (!reasons.length) {
      counts.healthy_deals++;
      return;
    }
    var bucket;
    if (reasons.indexOf('close_date_passed') >= 0 && daysPastClose > config.abandoned_after_days &&
        reasons.indexOf('no_next_step') >= 0) {
      bucket = 'close_or_requalify';
    } else if (reasons.indexOf('close_date_passed') >= 0) {
      bucket = 'past_close_date';
    } else if (reasons.indexOf('stuck_in_stage') >= 0) {
      bucket = 'stuck_in_stage';
    } else if (reasons.indexOf('no_next_step') >= 0) {
      bucket = 'no_next_step';
    } else {
      bucket = 'incomplete';
    }
    owners[ownerName].flagged_deals++;
    owners[ownerName].flagged_amount += amount || 0;
    findings.push({
      bucket: bucket,
      record_id: id,
      deal_name: cell(row, idx.name),
      pipeline: cell(row, idx.pipeline),
      stage: stage,
      owner: ownerName,
      amount: amount,
      close_date: formatDate(dates.close_date),
      days_past_close: daysPastClose,
      days_in_stage: daysInStage,
      stage_limit_days: limit,
      last_activity_date: formatDate(dates.last_activity),
      days_since_activity: daysSinceActivity,
      next_activity_date: futureStep ? formatDate(dates.next_activity) : '',
      reasons: reasons
    });
  });

  findings.sort(compareFindings_);
  findings.forEach(function (f, i) {
    f.rank = i + 1;
    f.next_step = nextStepFor(f);
  });

  var byBucket = {};
  var amountByBucket = {};
  BUCKETS.forEach(function (b) { byBucket[b] = 0; amountByBucket[b] = 0; });
  var flaggedAmount = 0;
  findings.forEach(function (f) {
    byBucket[f.bucket]++;
    amountByBucket[f.bucket] += f.amount || 0;
    flaggedAmount += f.amount || 0;
  });
  BUCKETS.forEach(function (b) { amountByBucket[b] = round2_(amountByBucket[b]); });

  var ownerRows = Object.keys(owners).map(function (k) {
    var o = owners[k];
    o.open_amount = round2_(o.open_amount);
    o.flagged_amount = round2_(o.flagged_amount);
    return o;
  }).filter(function (o) { return o.flagged_deals > 0; });
  ownerRows.sort(function (a, b) {
    if (a.flagged_amount !== b.flagged_amount) {
      return b.flagged_amount - a.flagged_amount;
    }
    return a.owner < b.owner ? -1 : (a.owner > b.owner ? 1 : 0);
  });

  var warnings = [];
  if (config.as_of_from_clock) {
    warnings.push('as_of was empty, so today\'s date was used. Set as_of to the export date for a result you can reproduce.');
  }
  if (idx.stage_entered < 0) {
    warnings.push('No Date entered current stage column, so no deal was checked for time in stage. Add the property to the export to catch stuck deals.');
  }
  if (idx.next_activity < 0) {
    warnings.push('No Next Activity Date column, so no deal was checked for a missing next step.');
  } else if (idx.last_activity < 0) {
    warnings.push('No Last Activity Date column, so every deal without a booked next step counts as quiet.');
  }
  if (idx.amount < 0) {
    warnings.push('No Amount column: deals are ranked without the amount at stake.');
  }
  var unknown = Object.keys(unknownStages).sort();
  if (unknown.length) {
    warnings.push('No stage limit set for: ' + unknown.join(', ') + '. The default of ' + config.default_stage_limit_days +
      ' days was used. Add them to stage_limits.');
  }
  if (counts.closed_skipped === 0 && counts.rows_read > 0 && idx.closed_won < 0 && idx.closed_lost < 0) {
    warnings.push('No deal matched closed_stages. If your closed stages have other names, set closed_stages, or every closed deal is being reviewed as open.');
  }
  if (counts.data_issues) {
    warnings.push(counts.data_issues + ' row(s) set aside; see the data issues list.');
  }
  if (findings.length > config.max_output_rows) {
    warnings.push('Output shows the first ' + config.max_output_rows + ' of ' + findings.length + ' rows.');
  }

  openAmount = round2_(openAmount);
  flaggedAmount = round2_(flaggedAmount);
  var summary = {
    as_of: formatDate(asOf),
    rows_read: counts.rows_read,
    closed_skipped: counts.closed_skipped,
    open_deals: counts.open_deals,
    healthy_deals: counts.healthy_deals,
    open_amount: openAmount,
    flagged_deals: findings.length,
    flagged_amount: flaggedAmount,
    flagged_share_of_open_amount: openAmount > 0 ? Math.round(flaggedAmount / openAmount * 1000) / 10 : null,
    by_bucket: byBucket,
    amount_by_bucket: amountByBucket,
    data_issues: counts.data_issues,
    warnings: warnings
  };
  return { summary: summary, findings: findings, owners: ownerRows, data_issues: issues };
}

/* --------------------------------------------------------------- writing */

var OUTPUT_HEADERS = [
  'Rank', 'Bucket', 'Record ID', 'Deal name', 'Owner', 'Stage', 'Amount', 'Close date', 'Days past close',
  'Days in stage', 'Stage limit', 'Last activity', 'Next activity', 'Reasons', 'Next step'
];

function blank_(v) {
  return v === null || v === undefined ? '' : v;
}

function bucketText_(s) {
  return BUCKETS.map(function (k) { return k + ': ' + s.by_bucket[k] + ' (' + s.amount_by_bucket[k] + ')'; }).join(', ');
}

function writeOutput_(ss, result, sourceLabel, config) {
  var sheet = ss.getSheetByName(TABS.OUTPUT);
  if (!sheet) {
    throw new Error('Missing the ' + TABS.OUTPUT + ' tab.');
  }
  sheet.clear();
  var s = result.summary;
  var header = [
    ['Stale-deal pipeline hygiene queue', 'source: ' + sourceLabel + ', as of ' + s.as_of],
    ['Rows read / closed skipped / open', s.rows_read + ' / ' + s.closed_skipped + ' / ' + s.open_deals],
    ['Open deals to review / healthy', s.flagged_deals + ' / ' + s.healthy_deals],
    ['Open amount / amount to review', s.open_amount + ' / ' + s.flagged_amount +
      (s.flagged_share_of_open_amount === null ? '' : ' (' + s.flagged_share_of_open_amount + '%)')],
    ['By bucket (amount)', bucketText_(s)],
    ['Data issues', s.data_issues],
    ['Warnings', s.warnings.join(' | ') || 'none'],
    ['', '']
  ];
  sheet.getRange(1, 1, header.length, 2).setValues(header);
  var row = header.length + 1;
  sheet.getRange(row, 1, 1, OUTPUT_HEADERS.length).setValues([OUTPUT_HEADERS]);
  var body = result.findings.slice(0, config.max_output_rows).map(function (f) {
    return [f.rank, f.bucket, f.record_id, f.deal_name, f.owner, f.stage, blank_(f.amount), f.close_date,
      blank_(f.days_past_close), blank_(f.days_in_stage), blank_(f.stage_limit_days), f.last_activity_date,
      f.next_activity_date, f.reasons.join(', '), f.next_step];
  });
  if (!body.length) {
    sheet.getRange(row + 1, 1, 1, 2)
      .setValues([['', 'No open deal needs review. The check ran and read ' + s.rows_read + ' rows.']]);
  } else {
    sheet.getRange(row + 1, 1, body.length, OUTPUT_HEADERS.length).setValues(body);
  }
  row = row + 2 + Math.max(body.length, 1);
  if (result.owners.length) {
    var ownerRows = [['By owner', 'Open deals', 'Open amount', 'Deals to review', 'Amount to review']].concat(
      result.owners.map(function (o) { return [o.owner, o.open_deals, o.open_amount, o.flagged_deals, o.flagged_amount]; }));
    sheet.getRange(row, 1, ownerRows.length, 5).setValues(ownerRows);
    row = row + ownerRows.length + 1;
  }
  if (result.data_issues.length) {
    var rows = [['Data issues', 'Record ID', 'Sheet row', 'Reason']].concat(
      result.data_issues.map(function (d) { return ['', d.record_id, d.row, d.reason]; }));
    sheet.getRange(row, 1, rows.length, 4).setValues(rows);
  }
}

function renderTextSummary_(result) {
  var s = result.summary;
  var lines = [
    'Stale-deal pipeline hygiene queue, as of ' + s.as_of,
    s.flagged_deals + ' of ' + s.open_deals + ' open deals to review, ' + s.flagged_amount + ' of ' + s.open_amount + ' open amount.',
    'By bucket: ' + bucketText_(s),
    ''
  ];
  result.findings.slice(0, 25).forEach(function (f) {
    lines.push('#' + f.rank + ' ' + f.bucket + ' ' + f.record_id + ' ' + f.deal_name + ' (' + f.owner + ', ' +
      blank_(f.amount) + '; ' + f.reasons.join(', ') + ')');
  });
  if (result.findings.length > 25) {
    lines.push('... and ' + (result.findings.length - 25) + ' more in the Output tab.');
  }
  if (result.owners.length) {
    lines.push('', 'By owner: ' + result.owners.map(function (o) {
      return o.owner + ' ' + o.flagged_deals + ' (' + o.flagged_amount + ')';
    }).join(', '));
  }
  if (s.warnings.length) {
    lines.push('', 'Warnings: ' + s.warnings.join(' | '));
  }
  return lines.join('\n');
}

if (typeof module !== 'undefined') {
  module.exports = {
    buildQueue: buildQueue,
    normaliseConfig: normaliseConfig,
    parseDate: parseDate,
    parseAmount: parseAmount,
    CONFIG_DEFAULTS: CONFIG_DEFAULTS,
    OUTPUT_HEADERS: OUTPUT_HEADERS,
    BUCKETS: BUCKETS
  };
}
