/**
 * Speed-to-lead breach queue
 * Ockhira Daily Automation Lab - 2026-11-12
 *
 * Reads one pasted CRM contact export and starts the first-touch clock at the
 * contact's create date, not at owner assignment. Lists new leads that are
 * past the response window with no first touch, leads that were touched late,
 * leads about to breach, and leads whose first touch cannot be timed from the
 * export. Counts business minutes only, if Config says so.
 *
 * It never contacts the CRM, never assigns an owner and never edits a record.
 * All thresholds live on the Config tab. Nothing here is a magic number.
 */

var TABS = {
  CONFIG: 'Config',
  INPUT: 'Input',
  OUTPUT: 'Output',
  FIXTURES: 'Fixtures'
};

var COLUMN_ALIASES = {
  id: ['Record ID', 'Contact ID', 'ID', 'hs_object_id'],
  created: ['Create Date', 'Create date', 'Created Date', 'createdate'],
  owner: ['Contact owner', 'Contact Owner', 'Owner', 'hubspot_owner_id'],
  owner_assigned: ['Owner assigned date', 'Owner Assigned Date', 'hubspot_owner_assigneddate'],
  first_engagement: ['Date of first engagement', 'Date Of First Engagement', 'First engagement date', 'hs_sa_first_engagement_date'],
  last_contacted: ['Last contacted', 'Last Contacted', 'notes_last_contacted'],
  stage: ['Lifecycle Stage', 'Lifecycle stage', 'lifecyclestage']
};

var CONFIG_DEFAULTS = {
  sla_minutes: 60,
  at_risk_pct: 75,
  business_hours_only: 1,
  business_day_start: '09:00',
  business_day_end: '18:00',
  business_days: 'Mon, Tue, Wed, Thu, Fri',
  holidays: '',
  lookback_days: 7,
  lifecycle_stages: 'Lead, Marketing Qualified Lead, Sales Qualified Lead',
  assignment_grace_minutes: 5,
  as_of: '',
  max_rows: 5000,
  max_output_rows: 200,
  email_recipient: ''
};

var BUCKETS = ['unowned_breach', 'owned_breach', 'touch_unverified', 'late_first_touch', 'at_risk'];
var DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
var MS_PER_MINUTE = 60000;
var MS_PER_DAY = 86400000;

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Speed-to-lead queue')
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

function runQueue_(tabName) {
  var ss = SpreadsheetApp.getActive();
  var tz = ss.getSpreadsheetTimeZone();
  var config = readConfig_(ss, tz);
  if (!config.as_of) {
    config.as_of = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm');
    config.as_of_from_clock = true;
  }
  var table = readTable_(ss, tabName, tz);
  var result = buildQueue(table, config);
  writeOutput_(ss, result, tabName, config);
  if (config.email_recipient) {
    var s = result.summary;
    MailApp.sendEmail(
      config.email_recipient,
      'Speed-to-lead: ' + s.breaches + ' breached, ' + (s.by_bucket.at_risk || 0) + ' at risk',
      renderTextSummary_(result)
    );
  }
}

/* --------------------------------------------------------------- reading */

function cellToText_(value, tz) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, tz, 'yyyy-MM-dd HH:mm:ss');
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
  return normaliseConfig(supplied);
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

function parseClock(text, key) {
  var m = /^(\d{1,2}):(\d{2})$/.exec(String(text).trim());
  if (!m || Number(m[1]) > 24 || Number(m[2]) > 59) {
    throw new Error('Config value ' + key + ' must be a time like 09:00.');
  }
  return Number(m[1]) * 60 + Number(m[2]);
}

function normaliseStage(raw) {
  return String(raw === null || raw === undefined ? '' : raw).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Reads a timestamp as wall-clock time and returns milliseconds on a UTC
 * scale, so no daylight-saving shift can move it. Returns null for an empty
 * value and NaN for text it cannot read.
 */
function parseTimestamp(raw) {
  var text = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!text) {
    return null;
  }
  var m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(text);
  if (!m) {
    return NaN;
  }
  var y = Number(m[1]);
  var mo = Number(m[2]);
  var d = Number(m[3]);
  var h = m[4] ? Number(m[4]) : 0;
  var mi = m[5] ? Number(m[5]) : 0;
  var s = m[6] ? Number(m[6]) : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) {
    return NaN;
  }
  var ms = Date.UTC(y, mo - 1, d, h, mi, s);
  var check = new Date(ms);
  if (check.getUTCDate() !== d) {
    return NaN;
  }
  return ms;
}

function hasZoneSuffix(raw) {
  return /(Z|[+-]\d{2}:?\d{2})$/.test(String(raw || '').trim()) && /\d{4}-\d{2}-\d{2}[ T]/.test(String(raw || ''));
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
  if (config.sla_minutes <= 0) {
    throw new Error('Config sla_minutes must be above zero.');
  }
  if (config.at_risk_pct <= 0 || config.at_risk_pct >= 100) {
    throw new Error('Config at_risk_pct must be between 0 and 100.');
  }
  if (config.lookback_days <= 0) {
    throw new Error('Config lookback_days must be above zero.');
  }
  config.day_start_min = parseClock(config.business_day_start, 'business_day_start');
  config.day_end_min = parseClock(config.business_day_end, 'business_day_end');
  if (config.day_end_min <= config.day_start_min) {
    throw new Error('Config business_day_end must be later than business_day_start.');
  }
  config.working_days = {};
  config.business_days.split(',').forEach(function (d) {
    var key = d.trim().toLowerCase().slice(0, 3);
    if (!key) {
      return;
    }
    if (DAY_NAMES.indexOf(key) < 0) {
      throw new Error('Config business_days has an unknown day: "' + d.trim() + '".');
    }
    config.working_days[DAY_NAMES.indexOf(key)] = true;
  });
  if (config.business_hours_only && !Object.keys(config.working_days).length) {
    throw new Error('Config business_days names no day.');
  }
  config.holiday_set = {};
  config.holidays.split(',').forEach(function (h) {
    var t = h.trim();
    if (!t) {
      return;
    }
    var ms = parseTimestamp(t);
    if (ms === null || isNaN(ms)) {
      throw new Error('Config holidays must be dates like 2026-12-25: "' + t + '".');
    }
    config.holiday_set[ms] = true;
  });
  config.stage_set = {};
  config.lifecycle_stages.split(',').forEach(function (s) {
    var n = normaliseStage(s);
    if (n) {
      config.stage_set[n] = true;
    }
  });
  if (config.as_of) {
    var asOf = parseTimestamp(config.as_of);
    if (asOf === null || isNaN(asOf)) {
      throw new Error('Config as_of must look like 2026-11-12 10:00.');
    }
    config.as_of_ms = asOf;
  }
  return config;
}

/** Minutes between two wall-clock instants, counting business hours only when Config says so. */
function elapsedMinutes(startMs, endMs, config) {
  if (endMs <= startMs) {
    return 0;
  }
  if (!config.business_hours_only) {
    return Math.round((endMs - startMs) / MS_PER_MINUTE);
  }
  var total = 0;
  var day = Math.floor(startMs / MS_PER_DAY) * MS_PER_DAY;
  for (; day < endMs; day += MS_PER_DAY) {
    var weekday = new Date(day).getUTCDay();
    if (!config.working_days[weekday] || config.holiday_set[day]) {
      continue;
    }
    var open = day + config.day_start_min * MS_PER_MINUTE;
    var close = day + config.day_end_min * MS_PER_MINUTE;
    var from = Math.max(open, startMs);
    var to = Math.min(close, endMs);
    if (to > from) {
      total += (to - from) / MS_PER_MINUTE;
    }
  }
  return Math.round(total);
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
  if (idx.created < 0) {
    throw new Error('No create-date column. Expected one of: ' + COLUMN_ALIASES.created.join(', ') + '.');
  }
  if (idx.first_engagement < 0 && idx.last_contacted < 0) {
    throw new Error('No first-touch column. Add one of: ' +
      COLUMN_ALIASES.first_engagement.concat(COLUMN_ALIASES.last_contacted).join(', ') + '.');
  }
  return idx;
}

function cell(row, i) {
  return i < 0 ? '' : String(row[i] === null || row[i] === undefined ? '' : row[i]).trim();
}

function formatMs(ms) {
  if (ms === null || ms === undefined) {
    return '';
  }
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
}

function nextStepFor(bucket, f, config) {
  switch (bucket) {
    case 'unowned_breach':
      return 'No owner and no logged touch after ' + f.minutes_open + ' minutes. Assign it and make the first contact now, then find the routing rule that left it unassigned.';
    case 'owned_breach':
      return 'Owned by ' + f.owner + ' with no logged touch after ' + f.minutes_open + ' minutes. Ask the owner to contact it now, or reassign it.';
    case 'touch_unverified':
      return 'Last contacted is set but Date of first engagement is empty, so the first touch cannot be timed. Open the activity timeline: an earlier owner or an unowned period probably reset the clock.';
    case 'late_first_touch':
      return f.assignment_explains_delay
        ? 'First touch came ' + f.minutes_to_first_touch + ' minutes after creation, but only ' + f.minutes_assigned_to_touch + ' after assignment. The delay is in routing, not in the owner: review the assignment rule.'
        : 'First touch came ' + f.minutes_to_first_touch + ' minutes after creation, over the ' + config.sla_minutes + '-minute window. Review with the owner.';
    case 'at_risk':
      return 'No logged touch yet; ' + (config.sla_minutes - f.minutes_open) + ' minutes left in the window. Contact it before it breaches.';
    default:
      return '';
  }
}

function buildQueue(table, config) {
  var idx = findColumns(table.headers);
  if (table.rows.length > config.max_rows) {
    throw new Error('The export has ' + table.rows.length + ' rows, more than the ' + config.max_rows +
      ' this template is tested to. Narrow the export to recent contacts.');
  }
  if (config.as_of_ms === undefined) {
    throw new Error('No as_of time. Set as_of on the Config tab, or run from the sheet menu.');
  }
  var asOf = config.as_of_ms;
  var windowStart = asOf - config.lookback_days * MS_PER_DAY;
  var filterStages = Object.keys(config.stage_set).length > 0 && idx.stage >= 0;
  var atRiskFrom = config.sla_minutes * config.at_risk_pct / 100;

  var counts = { rows_read: table.rows.length, in_scope: 0, outside_window: 0, stage_excluded: 0, stage_blank_included: 0, on_time: 0, waiting: 0, data_issues: 0 };
  var findings = [];
  var issues = [];
  var touchMinutes = [];
  var zoneSuffixSeen = false;

  table.rows.forEach(function (row, i) {
    var rowNumber = i + 2;
    var id = cell(row, idx.id) || ('row ' + rowNumber);
    var rawCreated = cell(row, idx.created);
    var rawFirst = cell(row, idx.first_engagement);
    var rawLast = cell(row, idx.last_contacted);
    var rawAssigned = cell(row, idx.owner_assigned);
    [rawCreated, rawFirst, rawLast, rawAssigned].forEach(function (r) {
      if (hasZoneSuffix(r)) {
        zoneSuffixSeen = true;
      }
    });
    var created = parseTimestamp(rawCreated);
    var first = parseTimestamp(rawFirst);
    var last = parseTimestamp(rawLast);
    var assigned = parseTimestamp(rawAssigned);

    function issue(reason) {
      counts.data_issues++;
      issues.push({ record_id: id, row: rowNumber, reason: reason });
    }
    if (created === null) {
      issue('Create date is empty.');
      return;
    }
    if (isNaN(created) || (first !== null && isNaN(first)) || (last !== null && isNaN(last)) || (assigned !== null && isNaN(assigned))) {
      issue('A date could not be read. Use YYYY-MM-DD HH:MM.');
      return;
    }
    if (created > asOf) {
      issue('Create date is after the as_of time.');
      return;
    }
    if (created < windowStart) {
      counts.outside_window++;
      return;
    }
    var stage = cell(row, idx.stage);
    if (filterStages) {
      if (!stage) {
        counts.stage_blank_included++;
      } else if (!config.stage_set[normaliseStage(stage)]) {
        counts.stage_excluded++;
        return;
      }
    }
    if ((first !== null && first < created) || (last !== null && last < created)) {
      issue('A touch date is earlier than the create date.');
      return;
    }
    counts.in_scope++;

    var owner = cell(row, idx.owner);
    var f = {
      record_id: id,
      created: formatMs(created),
      owner: owner,
      lifecycle_stage: stage,
      owner_assigned: formatMs(assigned),
      first_engagement: formatMs(first),
      last_contacted: formatMs(last),
      minutes_open: null,
      minutes_to_first_touch: null,
      minutes_to_assignment: null,
      minutes_assigned_to_touch: null,
      assignment_explains_delay: false,
      reassigned_after_creation: false
    };
    if (assigned !== null && assigned > created) {
      f.minutes_to_assignment = elapsedMinutes(created, assigned, config);
      f.reassigned_after_creation = (assigned - created) / MS_PER_MINUTE > config.assignment_grace_minutes;
    }

    var bucket = null;
    if (first !== null) {
      f.minutes_to_first_touch = elapsedMinutes(created, first, config);
      touchMinutes.push(f.minutes_to_first_touch);
      if (assigned !== null && assigned <= first) {
        f.minutes_assigned_to_touch = elapsedMinutes(Math.max(assigned, created), first, config);
      }
      if (f.minutes_to_first_touch > config.sla_minutes) {
        bucket = 'late_first_touch';
        f.assignment_explains_delay = f.minutes_assigned_to_touch !== null && f.minutes_assigned_to_touch <= config.sla_minutes;
      } else {
        counts.on_time++;
        return;
      }
    } else if (last !== null) {
      bucket = 'touch_unverified';
    } else {
      f.minutes_open = elapsedMinutes(created, asOf, config);
      if (f.minutes_open > config.sla_minutes) {
        bucket = owner ? 'owned_breach' : 'unowned_breach';
      } else if (f.minutes_open >= atRiskFrom) {
        bucket = 'at_risk';
      } else {
        counts.waiting++;
        return;
      }
    }
    f.bucket = bucket;
    f.next_step = nextStepFor(bucket, f, config);
    findings.push(f);
  });

  findings.sort(function (a, b) {
    var pa = BUCKETS.indexOf(a.bucket);
    var pb = BUCKETS.indexOf(b.bucket);
    if (pa !== pb) {
      return pa - pb;
    }
    var ma = a.minutes_open !== null ? a.minutes_open : (a.minutes_to_first_touch || 0);
    var mb = b.minutes_open !== null ? b.minutes_open : (b.minutes_to_first_touch || 0);
    if (mb !== ma) {
      return mb - ma;
    }
    return a.record_id < b.record_id ? -1 : (a.record_id > b.record_id ? 1 : 0);
  });
  findings.forEach(function (f, i) { f.rank = i + 1; });

  var byBucket = {};
  findings.forEach(function (f) { byBucket[f.bucket] = (byBucket[f.bucket] || 0) + 1; });
  var breaches = (byBucket.unowned_breach || 0) + (byBucket.owned_breach || 0) + (byBucket.late_first_touch || 0);
  var decided = breaches + counts.on_time;
  var sorted = touchMinutes.slice().sort(function (a, b) { return a - b; });
  var median = null;
  if (sorted.length) {
    var mid = Math.floor(sorted.length / 2);
    median = sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  }
  var clockGap = findings.filter(function (f) { return f.assignment_explains_delay; }).length;

  var warnings = [];
  if (config.as_of_from_clock) {
    warnings.push('as_of was empty, so the clock ran to the moment of this run. Set as_of to the export time for a result you can reproduce.');
  }
  if (idx.first_engagement < 0) {
    warnings.push('No Date of first engagement column: touched leads cannot be timed, so every touched lead is listed as touch_unverified.');
  }
  if (idx.last_contacted < 0) {
    warnings.push('No Last contacted column: a lead touched by an earlier owner will look untouched and may be listed as a breach.');
  }
  if (idx.owner_assigned < 0) {
    warnings.push('No Owner assigned date column: the queue cannot say whether a late touch was a routing delay.');
  }
  if (idx.owner < 0) {
    warnings.push('No owner column: every untouched breach is listed as unowned_breach.');
  }
  if (idx.stage < 0 && Object.keys(config.stage_set).length) {
    warnings.push('No lifecycle stage column, so the lifecycle_stages filter was not applied.');
  }
  if (counts.stage_blank_included) {
    warnings.push(counts.stage_blank_included + ' contact(s) with a blank lifecycle stage were kept in scope.');
  }
  if (zoneSuffixSeen) {
    warnings.push('Some timestamps carried a time-zone suffix. All timestamps are read as wall-clock times in one zone; check the export used the account time zone throughout.');
  }
  if (counts.data_issues) {
    warnings.push(counts.data_issues + ' row(s) set aside for unreadable or inconsistent dates; see the data issues list.');
  }
  if (findings.length > config.max_output_rows) {
    warnings.push('Output shows the first ' + config.max_output_rows + ' of ' + findings.length + ' rows.');
  }

  return {
    summary: {
      as_of: formatMs(asOf),
      window: config.lookback_days + ' days',
      sla_minutes: config.sla_minutes,
      clock: config.business_hours_only ? 'business minutes, ' + config.business_day_start + '-' + config.business_day_end + ' ' + config.business_days : 'calendar minutes',
      rows_read: counts.rows_read,
      in_scope: counts.in_scope,
      outside_window: counts.outside_window,
      stage_excluded: counts.stage_excluded,
      data_issues: counts.data_issues,
      on_time: counts.on_time,
      waiting: counts.waiting,
      breaches: breaches,
      sla_met_pct: decided ? Math.round((counts.on_time / decided) * 1000) / 10 : null,
      median_minutes_to_first_touch: median,
      late_because_of_routing: clockGap,
      by_bucket: byBucket,
      warnings: warnings
    },
    findings: findings,
    data_issues: issues
  };
}

/* --------------------------------------------------------------- writing */

var OUTPUT_HEADERS = [
  'Rank', 'Bucket', 'Record ID', 'Created', 'Owner', 'Stage', 'Owner assigned',
  'First engagement', 'Last contacted', 'Minutes open', 'Minutes to first touch',
  'Minutes to assignment', 'Minutes assigned to touch', 'Next step'
];

function countText_(obj) {
  return Object.keys(obj).sort().map(function (k) { return k + ': ' + obj[k]; }).join(', ') || 'none';
}

function blank_(v) {
  return v === null || v === undefined ? '' : v;
}

function writeOutput_(ss, result, sourceLabel, config) {
  var sheet = ss.getSheetByName(TABS.OUTPUT);
  if (!sheet) {
    throw new Error('Missing the ' + TABS.OUTPUT + ' tab.');
  }
  sheet.clear();
  var s = result.summary;
  var header = [
    ['Speed-to-lead breach queue', 'source: ' + sourceLabel + ', as of ' + s.as_of],
    ['Clock', s.clock + '; window ' + s.sla_minutes + ' minutes from create date'],
    ['Rows read / in scope', s.rows_read + ' / ' + s.in_scope],
    ['Breaches (untouched past window or touched late)', s.breaches],
    ['First-touch window met', s.sla_met_pct === null ? 'no decided leads' : s.sla_met_pct + '% of decided leads'],
    ['Median minutes to first touch', blank_(s.median_minutes_to_first_touch)],
    ['Late only because of routing', s.late_because_of_routing],
    ['Listed by bucket', countText_(s.by_bucket)],
    ['On time / still inside the window', s.on_time + ' / ' + s.waiting],
    ['Outside the lookback / stage excluded / data issues', s.outside_window + ' / ' + s.stage_excluded + ' / ' + s.data_issues],
    ['Warnings', s.warnings.join(' | ') || 'none'],
    ['', '']
  ];
  sheet.getRange(1, 1, header.length, 2).setValues(header);
  var startRow = header.length + 1;
  sheet.getRange(startRow, 1, 1, OUTPUT_HEADERS.length).setValues([OUTPUT_HEADERS]);
  var body = result.findings.slice(0, config.max_output_rows).map(function (f) {
    return [f.rank, f.bucket, f.record_id, f.created, f.owner, f.lifecycle_stage, f.owner_assigned,
      f.first_engagement, f.last_contacted, blank_(f.minutes_open), blank_(f.minutes_to_first_touch),
      blank_(f.minutes_to_assignment), blank_(f.minutes_assigned_to_touch), f.next_step];
  });
  if (!body.length) {
    sheet.getRange(startRow + 1, 1, 1, 2)
      .setValues([['', 'No lead is past or near the window. The check ran and read ' + s.rows_read + ' rows.']]);
  } else {
    sheet.getRange(startRow + 1, 1, body.length, OUTPUT_HEADERS.length).setValues(body);
  }
  if (result.data_issues.length) {
    var issueRow = startRow + 2 + Math.max(body.length, 1);
    var rows = [['Data issues', 'Record ID', 'Sheet row', 'Reason']].concat(
      result.data_issues.map(function (d) { return ['', d.record_id, d.row, d.reason]; }));
    sheet.getRange(issueRow, 1, rows.length, 4).setValues(rows);
  }
}

function renderTextSummary_(result) {
  var s = result.summary;
  var lines = [
    'Speed-to-lead breach queue, as of ' + s.as_of,
    'Breaches: ' + s.breaches + '. At risk: ' + (s.by_bucket.at_risk || 0) + '. In scope: ' + s.in_scope + ' of ' + s.rows_read + ' rows.',
    'Window met: ' + (s.sla_met_pct === null ? 'n/a' : s.sla_met_pct + '%') + '. Late only because of routing: ' + s.late_because_of_routing + '.',
    ''
  ];
  result.findings.slice(0, 25).forEach(function (f) {
    lines.push('#' + f.rank + ' ' + f.bucket + ' ' + f.record_id + ' (' + (f.owner || 'no owner') + ')');
  });
  if (result.findings.length > 25) {
    lines.push('... and ' + (result.findings.length - 25) + ' more in the Output tab.');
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
    elapsedMinutes: elapsedMinutes,
    parseTimestamp: parseTimestamp,
    CONFIG_DEFAULTS: CONFIG_DEFAULTS,
    OUTPUT_HEADERS: OUTPUT_HEADERS
  };
}
