/**
 * CRM near-duplicate contact queue
 * Ockhira Daily Automation Lab - 2026-10-22
 *
 * Reads one pasted CRM contact export and groups records whose email
 * addresses differ only in ways that do not change the mailbox: letter case,
 * stray spaces, a +tag, Gmail dots or googlemail.com versus gmail.com. Each
 * group is ranked by how much it is likely to hurt (two records both active,
 * two owners, two lifecycle stages) so a person can review the worst first.
 * It never contacts the CRM, never merges, and never edits the Input tab.
 *
 * All thresholds live on the Config tab. Nothing here is a magic number.
 */

var TABS = {
  CONFIG: 'Config',
  INPUT: 'Input',
  OUTPUT: 'Output',
  FIXTURES: 'Fixtures'
};

var EMAIL_HEADERS = ['Email', 'Email Address', 'email', 'E-mail'];
var ID_HEADERS = ['Record ID', 'Contact ID', 'ID', 'Profile ID'];
var CREATED_HEADERS = ['Create Date', 'Created Date', 'Created', 'Date Created'];
var ACTIVITY_HEADERS = ['Last Activity Date', 'Last Contacted', 'Last Engagement Date', 'Last Activity'];
var OWNER_HEADERS = ['Contact owner', 'Contact Owner', 'Owner'];
var STAGE_HEADERS = ['Lifecycle Stage', 'Lifecycle stage'];

var CONFIG_DEFAULTS = {
  strip_plus_tags: 1,
  gmail_domains: 'gmail.com, googlemail.com',
  activity_window_days: 90,
  as_of_date: '',
  max_rows: 5000,
  top_groups_in_email: 25,
  email_recipient: ''
};

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Duplicate contact queue')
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
      'Duplicate contact queue: ' + result.summary.groups + ' groups',
      renderTextSummary_(result, config)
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
    } else if (value instanceof Date) {
      config[key] = isoDate(value);
    } else {
      config[key] = String(value).trim();
    }
  });
  if (config.strip_plus_tags !== 0 && config.strip_plus_tags !== 1) {
    throw new Error('Config strip_plus_tags must be 1 (strip) or 0 (keep).');
  }
  if (config.as_of_date !== '' && parseDate(config.as_of_date) === null) {
    throw new Error('Config as_of_date must be a date such as 2026-10-22, or empty for today.');
  }
  return config;
}

function isoDate(d) {
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

/** Returns a UTC midnight timestamp in ms, or null when the value is not a date. */
function parseDate(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  var d = value instanceof Date ? value : null;
  if (!d) {
    var raw = String(value).trim();
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
    if (m) {
      d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    } else {
      var t = Date.parse(raw);
      d = isFinite(t) ? new Date(t) : null;
    }
  }
  if (!d || !isFinite(d.getTime())) {
    return null;
  }
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function cell(row, idx) {
  if (idx < 0) {
    return '';
  }
  var v = row[idx];
  return v === null || v === undefined ? '' : (v instanceof Date ? isoDate(v) : String(v).trim());
}

function findColumn(headers, names) {
  for (var i = 0; i < names.length; i++) {
    if (headers.indexOf(names[i]) >= 0) {
      return headers.indexOf(names[i]);
    }
  }
  return -1;
}

function listOf(text) {
  return String(text).split(',').map(function (t) { return t.trim().toLowerCase(); })
    .filter(function (t) { return t !== ''; });
}

/**
 * Reduces an address to the key that identifies its mailbox, and reports
 * which reductions were needed. Returns null for text that is not an address.
 * Match types, strongest first: identical, case_or_space, gmail_dots, plus_tag.
 */
function mailboxKey(raw, config) {
  var original = String(raw === null || raw === undefined ? '' : raw);
  var trimmed = original.trim();
  var at = trimmed.lastIndexOf('@');
  if (at <= 0 || at === trimmed.length - 1 || /\s/.test(trimmed)) {
    return null;
  }
  var local = trimmed.slice(0, at).toLowerCase();
  var domain = trimmed.slice(at + 1).toLowerCase();
  var adjustments = [];
  if (original !== trimmed || trimmed !== trimmed.toLowerCase()) {
    adjustments.push('case_or_space');
  }
  var gmail = listOf(config.gmail_domains);
  var isGmail = gmail.indexOf(domain) >= 0;
  if (config.strip_plus_tags === 1 && local.indexOf('+') > 0) {
    local = local.slice(0, local.indexOf('+'));
    adjustments.push('plus_tag');
  }
  if (isGmail) {
    if (local.indexOf('.') >= 0) {
      local = local.replace(/\./g, '');
      adjustments.push('gmail_dots');
    }
    if (domain !== gmail[0]) {
      domain = gmail[0];
      adjustments.push('gmail_domain_alias');
    }
  }
  return { key: local + '@' + domain, adjustments: adjustments };
}

var MATCH_LABELS = {
  case_or_space: 'letter case or spaces',
  plus_tag: '+tag',
  gmail_dots: 'Gmail dots',
  gmail_domain_alias: 'googlemail.com alias'
};

function buildQueue(table, config) {
  var headers = table.headers;
  var eIdx = findColumn(headers, EMAIL_HEADERS);
  if (eIdx < 0) {
    throw new Error('No email column. Expected one of: ' + EMAIL_HEADERS.join(', ') + '.');
  }
  if (table.rows.length > config.max_rows) {
    throw new Error('The table has more than ' + config.max_rows +
      ' rows. That is above the tested limit; use the Python fallback.');
  }
  var idIdx = findColumn(headers, ID_HEADERS);
  var createdIdx = findColumn(headers, CREATED_HEADERS);
  var activityIdx = findColumn(headers, ACTIVITY_HEADERS);
  var ownerIdx = findColumn(headers, OWNER_HEADERS);
  var stageIdx = findColumn(headers, STAGE_HEADERS);

  var asOf = config.as_of_date === ''
    ? parseDate(new Date())
    : parseDate(config.as_of_date);
  var windowMs = config.activity_window_days * 86400000;

  var skippedBlank = 0;
  var skippedInvalid = 0;
  var groupsByKey = {};
  var order = [];
  var withEmail = 0;

  table.rows.forEach(function (row, i) {
    var rawEmail = cell(row, eIdx);
    if (rawEmail === '') {
      skippedBlank++;
      return;
    }
    var parsed = mailboxKey(row[eIdx], config);
    if (!parsed) {
      skippedInvalid++;
      return;
    }
    withEmail++;
    var rec = {
      row_number: i + 2,
      id: idIdx >= 0 ? cell(row, idIdx) : '',
      email: String(row[eIdx]),
      adjustments: parsed.adjustments,
      created: parseDate(row[createdIdx]),
      activity: activityIdx >= 0 ? parseDate(row[activityIdx]) : null,
      owner: cell(row, ownerIdx),
      stage: cell(row, stageIdx)
    };
    if (!groupsByKey[parsed.key]) {
      groupsByKey[parsed.key] = [];
      order.push(parsed.key);
    }
    groupsByKey[parsed.key].push(rec);
  });

  var groups = [];
  order.forEach(function (key) {
    var recs = groupsByKey[key];
    if (recs.length < 2) {
      return;
    }
    var types = {};
    var exactCopies = false;
    var seenRaw = {};
    recs.forEach(function (r) {
      r.adjustments.forEach(function (a) { types[a] = true; });
      if (seenRaw[r.email]) { exactCopies = true; }
      seenRaw[r.email] = true;
    });
    var distinctRaw = Object.keys(seenRaw).length;
    var matchTypes = [];
    if (exactCopies) { matchTypes.push('identical address'); }
    Object.keys(MATCH_LABELS).forEach(function (t) {
      if (types[t]) { matchTypes.push(MATCH_LABELS[t]); }
    });
    var active = recs.filter(function (r) {
      return r.activity !== null && asOf - r.activity >= 0 && asOf - r.activity <= windowMs;
    });
    var owners = {};
    var stages = {};
    recs.forEach(function (r) {
      if (r.owner) { owners[r.owner] = true; }
      if (r.stage) { stages[r.stage] = true; }
    });
    var flags = [];
    if (activityIdx >= 0 && active.length >= 2) { flags.push('both_recently_active'); }
    if (Object.keys(owners).length >= 2) { flags.push('owner_conflict'); }
    if (Object.keys(stages).length >= 2) { flags.push('stage_conflict'); }
    var tier = (flags.indexOf('both_recently_active') >= 0 || flags.indexOf('owner_conflict') >= 0)
      ? 'high'
      : (flags.indexOf('stage_conflict') >= 0 ? 'medium' : 'low');
    var sorted = recs.slice().sort(function (a, b) {
      var ca = a.created === null ? Infinity : a.created;
      var cb = b.created === null ? Infinity : b.created;
      if (ca !== cb) { return ca - cb; }
      return a.row_number - b.row_number;
    });
    var lastActivity = null;
    recs.forEach(function (r) {
      if (r.activity !== null && (lastActivity === null || r.activity > lastActivity)) {
        lastActivity = r.activity;
      }
    });
    groups.push({
      key: key,
      records: recs.length,
      tier: tier,
      match_types: matchTypes,
      flags: flags,
      emails: sorted.map(function (r) { return r.email; }),
      record_ids: sorted.map(function (r) { return r.id || ('row ' + r.row_number); }),
      oldest_created: sorted[0].created === null ? '' : isoDate(new Date(sorted[0].created)),
      last_activity: lastActivity === null ? '' : isoDate(new Date(lastActivity)),
      owners: Object.keys(owners).sort(),
      stages: Object.keys(stages).sort(),
      weak_only: distinctRaw > 1 && Object.keys(types).length === 1 && !!types.plus_tag && !exactCopies,
      next_step: ''
    });
  });

  var tierOrder = { high: 0, medium: 1, low: 2 };
  groups.sort(function (a, b) {
    if (tierOrder[a.tier] !== tierOrder[b.tier]) { return tierOrder[a.tier] - tierOrder[b.tier]; }
    if (b.records !== a.records) { return b.records - a.records; }
    return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0);
  });
  groups.forEach(function (g, i) {
    g.rank = i + 1;
    g.next_step = nextStep_(g);
  });

  var warnings = [];
  if (activityIdx < 0) {
    warnings.push('No last-activity column was pasted, so "both recently active" cannot be checked and tiers rest on owner and lifecycle conflicts only.');
  }
  if (ownerIdx < 0 && stageIdx < 0) {
    warnings.push('No owner or lifecycle column was pasted, so every group is low tier.');
  }
  if (idIdx < 0) {
    warnings.push('No record ID column was pasted, so records are named by their row number on the Input tab.');
  }
  if (config.strip_plus_tags === 1 && groups.some(function (g) { return g.weak_only; })) {
    warnings.push('Some groups match only on a +tag. A +tag usually still reaches one mailbox, but not every mail system treats it that way; confirm before merging.');
  }
  var tiers = { high: 0, medium: 0, low: 0 };
  var recordsInGroups = 0;
  groups.forEach(function (g) { tiers[g.tier]++; recordsInGroups += g.records; });
  return {
    summary: {
      rows_read: table.rows.length,
      rows_with_email: withEmail,
      skipped_blank_email: skippedBlank,
      skipped_not_an_address: skippedInvalid,
      groups: groups.length,
      records_in_groups: recordsInGroups,
      high: tiers.high,
      medium: tiers.medium,
      low: tiers.low,
      as_of_date: isoDate(new Date(asOf)),
      warnings: warnings
    },
    queue: groups
  };
}

function nextStep_(g) {
  var parts = [];
  if (g.flags.indexOf('both_recently_active') >= 0) {
    parts.push('More than one record has recent activity, so history is split across them: open each timeline before choosing which record to keep.');
  }
  if (g.flags.indexOf('owner_conflict') >= 0) {
    parts.push('The records have different owners: agree who keeps the contact first.');
  }
  if (g.flags.indexOf('stage_conflict') >= 0) {
    parts.push('The records sit at different lifecycle stages: check which stage is current.');
  }
  parts.push('Compare the records side by side in the CRM, and treat a merge as permanent unless your CRM documents an undo.');
  return parts.join(' ');
}

/* --------------------------------------------------------------- writing */

var OUTPUT_HEADERS = [
  'Rank', 'Tier', 'Mailbox key', 'Records', 'Emails as exported', 'Why they match', 'Record IDs',
  'Oldest create date', 'Latest activity', 'Owners', 'Lifecycle stages', 'Flags', 'Next step'
];

function writeOutput_(ss, result, sourceLabel) {
  var sheet = ss.getSheetByName(TABS.OUTPUT);
  if (!sheet) {
    throw new Error('Missing the ' + TABS.OUTPUT + ' tab.');
  }
  sheet.clear();
  var s = result.summary;
  var header = [
    ['Duplicate contact queue', 'source: ' + sourceLabel],
    ['Run date used for activity window', s.as_of_date],
    ['Rows read', s.rows_read],
    ['Rows with a usable email', s.rows_with_email],
    ['Skipped: blank email', s.skipped_blank_email],
    ['Skipped: not an address', s.skipped_not_an_address],
    ['Groups of near-duplicate records', s.groups],
    ['Records inside those groups', s.records_in_groups],
    ['High / medium / low', s.high + ' / ' + s.medium + ' / ' + s.low],
    ['Warnings', s.warnings.join(' | ') || 'none'],
    ['', '']
  ];
  sheet.getRange(1, 1, header.length, 2).setValues(header);
  var startRow = header.length + 1;
  sheet.getRange(startRow, 1, 1, OUTPUT_HEADERS.length).setValues([OUTPUT_HEADERS]);
  if (!result.queue.length) {
    sheet.getRange(startRow + 1, 1, 1, 2)
      .setValues([['', 'No near-duplicate groups found. The queue ran and read ' + s.rows_read + ' rows.']]);
    return;
  }
  var body = result.queue.map(function (g) {
    return [g.rank, g.tier, g.key, g.records, g.emails.join('; '), g.match_types.join(', '),
      g.record_ids.join('; '), g.oldest_created, g.last_activity, g.owners.join('; '),
      g.stages.join('; '), g.flags.join(', '), g.next_step];
  });
  sheet.getRange(startRow + 1, 1, body.length, OUTPUT_HEADERS.length).setValues(body);
}

function renderTextSummary_(result, config) {
  var s = result.summary;
  var lines = [
    'Duplicate contact queue (run date ' + s.as_of_date + ')',
    'Groups: ' + s.groups + ' (high ' + s.high + ', medium ' + s.medium + ', low ' + s.low + ')',
    'Records inside groups: ' + s.records_in_groups,
    ''
  ];
  var cap = config ? config.top_groups_in_email : 25;
  result.queue.slice(0, cap).forEach(function (g) {
    lines.push('#' + g.rank + ' [' + g.tier + '] ' + g.key + ' - ' + g.records + ' records (' + g.match_types.join(', ') + ')');
  });
  if (result.queue.length > cap) {
    lines.push('... and ' + (result.queue.length - cap) + ' more in the Output tab.');
  }
  return lines.join('\n');
}

if (typeof module !== 'undefined') {
  module.exports = {
    buildQueue: buildQueue,
    mailboxKey: mailboxKey,
    normaliseConfig: normaliseConfig,
    parseDate: parseDate,
    CONFIG_DEFAULTS: CONFIG_DEFAULTS,
    OUTPUT_HEADERS: OUTPUT_HEADERS
  };
}
