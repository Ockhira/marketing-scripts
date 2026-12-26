/**
 * Meta lead form to CRM gap queue
 * Ockhira Daily Automation Lab - 2026-12-26
 *
 * Compares Meta lead form downloads with a CRM contact export and lists:
 *   missing                no contact in the CRM matches the lead
 *   enquiry_not_recorded   the contact was there already, but its last form
 *                          submission is older than this lead
 *   arrived_late           the contact was created days after the lead
 * It also reads the pattern per form, because a form that never arrives, a
 * form that stopped and leads without an email address need different fixes.
 *
 * It never contacts Meta or the CRM. It reads two tabs and writes one.
 * The optional email carries counts and form names, never a lead's details.
 */

var TABS = { CONFIG: 'Config', META: 'Meta leads', CRM: 'CRM contacts', OUTPUT: 'Output' };

var META_ALIASES = {
  id: ['id', 'lead_id', 'leadgen_id'],
  created: ['created_time', 'created time', 'date created'],
  form: ['form_name', 'form name'],
  form_id: ['form_id', 'form id'],
  campaign: ['campaign_name', 'campaign name'],
  organic: ['is_organic'],
  email: ['email', 'email_address', 'work_email', 'e-mail'],
  phone: ['phone_number', 'phone', 'work_phone_number', 'mobile_number'],
  name: ['full_name', 'full name', 'name'],
  first_name: ['first_name', 'first name'],
  last_name: ['last_name', 'last name']
};

var CRM_ALIASES = {
  id: ['Record ID', 'Contact ID', 'hs_object_id', 'ID'],
  lead_id: ['Meta lead ID', 'Facebook lead ID', 'leadgen_id', 'lead_id'],
  email: ['Email', 'Email address', 'E-mail'],
  more_emails: ['Additional email addresses', 'hs_additional_emails', 'Secondary email'],
  phone: ['Phone Number', 'Phone', 'phone_number'],
  mobile: ['Mobile Phone Number', 'Mobile', 'Mobile phone', 'mobilephone'],
  created: ['Create Date', 'Created date', 'Date created', 'createdate'],
  last_form: ['Recent Conversion Date', 'Last form submission date', 'recent_conversion_date'],
  owner: ['Contact owner', 'Owner', 'hubspot_owner_id']
};

var CONFIG_DEFAULTS = {
  as_of: '',
  grace_hours: 24,
  late_after_days: 2,
  phone_digits: 9,
  run_length: 3,
  cost_per_lead: 0,
  slash_date_order: 'MDY',
  max_rows: 20000,
  max_output_rows: 500,
  email_recipient: ''
};

var BUCKETS = ['missing', 'enquiry_not_recorded', 'arrived_late'];
var HOUR = 3600000;
var DAY = 24 * HOUR;

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Lead gap queue')
    .addItem('Compare Meta leads with the CRM', 'runLeadGapQueue')
    .addToUi();
}

function runLeadGapQueue() {
  var ss = SpreadsheetApp.getActive();
  var tz = ss.getSpreadsheetTimeZone();
  var supplied = readConfig_(ss, tz);
  if (!supplied.as_of) {
    supplied.as_of = new Date().toISOString();
    supplied.as_of_from_clock = true;
  }
  var config = normaliseConfig(supplied);
  var result = buildQueue(readRows_(ss, TABS.META, tz), readRows_(ss, TABS.CRM, tz), config);
  writeOutput_(ss, result, config);
  if (config.email_recipient) {
    var s = result.summary;
    MailApp.sendEmail(config.email_recipient,
      'Meta lead gap: ' + s.by_bucket.missing + ' people missing from the CRM, ' + s.leads_judged + ' leads checked',
      renderTextSummary(result));
  }
}

/* --------------------------------------------------------------- reading */

function cellToText_(value, tz) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, tz, 'yyyy-MM-dd HH:mm');
  }
  return value === null || value === undefined ? '' : String(value);
}

function readConfig_(ss, tz) {
  var supplied = {};
  var sheet = ss.getSheetByName(TABS.CONFIG);
  if (!sheet) {
    return supplied;
  }
  sheet.getDataRange().getValues().slice(1).forEach(function (row) {
    var key = String(row[0]).trim();
    if (key) {
      supplied[key] = cellToText_(row[1], tz);
    }
  });
  return supplied;
}

function readRows_(ss, tabName, tz) {
  var sheet = ss.getSheetByName(tabName);
  if (!sheet) {
    throw new Error('Missing the "' + tabName + '" tab.');
  }
  return sheet.getDataRange().getValues().map(function (row) {
    return row.map(function (c) { return cellToText_(c, tz); });
  });
}

/* ----------------------------------------------------------- pure engine */

function text_(v) {
  return String(v === null || v === undefined ? '' : v).replace(/^\uFEFF/, '').trim();
}

/** Meta prefixes identifiers with a letter, as in l:123 or p:+1202. */
function stripPrefix(raw) {
  return text_(raw).replace(/^[a-z]{1,2}:/i, '').trim();
}

function normEmail(raw) {
  var e = text_(raw).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}

/** Last N digits, so +44 7700 900123 and 07700 900123 compare equal. */
function normPhone(raw, digits) {
  var d = stripPrefix(raw).replace(/\D/g, '');
  return d.length >= digits ? d.slice(-digits) : '';
}

/**
 * Milliseconds, null for blank, NaN for unreadable. An explicit offset is
 * honoured; without one the value is read as UTC, which is why every
 * comparison between the two systems allows a day either way.
 */
function parseTime(raw, slashOrder) {
  var t = text_(raw);
  if (!t) {
    return null;
  }
  var y, mo, d, rest;
  var m = /^(\d{4})-(\d{1,2})-(\d{1,2})(.*)$/.exec(t);
  if (m) {
    y = +m[1]; mo = +m[2]; d = +m[3]; rest = m[4];
  } else {
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(.*)$/.exec(t);
    if (!m) {
      return NaN;
    }
    y = +m[3];
    mo = slashOrder === 'DMY' ? +m[2] : +m[1];
    d = slashOrder === 'DMY' ? +m[1] : +m[2];
    rest = m[4];
  }
  var day = Date.UTC(y, mo - 1, d);
  var check = new Date(day);
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    return NaN;
  }
  if (!rest.trim()) {
    return day;
  }
  m = /^[T ,]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*([ap]m)?\s*(Z|UTC|[+-]\d{2}:?\d{2})?$/i.exec(rest);
  if (!m) {
    return NaN;
  }
  var h = +m[1];
  if (m[4]) {
    h = h % 12 + (/pm/i.test(m[4]) ? 12 : 0);
  }
  if (h > 23 || +m[2] > 59) {
    return NaN;
  }
  var ms = day + h * HOUR + (+m[2]) * 60000 + (+(m[3] || 0)) * 1000;
  var o = /^([+-])(\d{2}):?(\d{2})$/.exec(m[5] || '');
  if (o) {
    ms -= (o[1] === '-' ? -1 : 1) * ((+o[2]) * HOUR + (+o[3]) * 60000);
  }
  return ms;
}

function stamp(ms) {
  return ms === null || ms === undefined ? '' : new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
}

function normaliseConfig(supplied) {
  var config = {};
  Object.keys(CONFIG_DEFAULTS).forEach(function (key) {
    var given = supplied ? text_(supplied[key]) : '';
    var value = given === '' ? CONFIG_DEFAULTS[key] : given;
    if (typeof CONFIG_DEFAULTS[key] === 'number') {
      value = Number(value);
      if (!isFinite(value) || value < 0) {
        throw new Error('Config value ' + key + ' must be a non-negative number.');
      }
    }
    config[key] = value;
  });
  if (config.phone_digits < 7 || config.phone_digits > 12) {
    throw new Error('Config phone_digits must be between 7 and 12.');
  }
  if (config.run_length < 2) {
    throw new Error('Config run_length must be 2 or more.');
  }
  config.slash_date_order = String(config.slash_date_order).toUpperCase();
  if (config.slash_date_order !== 'MDY' && config.slash_date_order !== 'DMY') {
    throw new Error('Config slash_date_order must be MDY or DMY.');
  }
  config.as_of_from_clock = !!(supplied && supplied.as_of_from_clock);
  config.as_of_ms = parseTime(config.as_of, config.slash_date_order);
  if (config.as_of_ms === null || isNaN(config.as_of_ms)) {
    throw new Error('Config as_of must be the time of the CRM export, like 2026-12-26 09:00.');
  }
  return config;
}

function columns_(headers, aliases) {
  var low = headers.map(function (h) { return text_(h).toLowerCase(); });
  var idx = {};
  Object.keys(aliases).forEach(function (key) {
    idx[key] = -1;
    aliases[key].forEach(function (a) {
      if (idx[key] < 0) {
        idx[key] = low.indexOf(a.toLowerCase());
      }
    });
  });
  return idx;
}

function isBlankRow_(row) {
  return !row.some(function (c) { return text_(c) !== ''; });
}

function isMetaHeader_(row) {
  var idx = columns_(row, { id: META_ALIASES.id, created: META_ALIASES.created });
  return idx.id >= 0 && idx.created >= 0;
}

function isTestLead_(row) {
  return row.some(function (c) {
    return /test lead: dummy data/i.test(text_(c)) || /^test@(fb|meta|facebook)\.com$/i.test(text_(c));
  });
}

/** Form downloads have different questions, so each may bring its own header row. */
function readMeta_(rows, config, issues) {
  var leads = [];
  var idx = null;
  var seen = {};
  var counts = { rows: 0, test: 0, duplicate: 0 };
  rows.forEach(function (row, i) {
    if (isBlankRow_(row)) {
      return;
    }
    if (isMetaHeader_(row)) {
      idx = columns_(row, META_ALIASES);
      if (idx.email < 0 && idx.phone < 0) {
        throw new Error('The Meta header on row ' + (i + 1) + ' has no email or phone column. Rename your contact question to email or phone_number.');
      }
      return;
    }
    if (!idx) {
      throw new Error('The first row of "' + TABS.META + '" must be the Meta header row, with id and created_time.');
    }
    counts.rows++;
    function at(k) { return idx[k] < 0 ? '' : text_(row[idx[k]]); }
    var id = stripPrefix(at('id'));
    if (isTestLead_(row)) {
      counts.test++;
      return;
    }
    if (id && seen[id]) {
      counts.duplicate++;
      return;
    }
    if (id) {
      seen[id] = true;
    }
    var created = parseTime(at('created'), config.slash_date_order);
    if (created === null || isNaN(created)) {
      issues.push({ source: 'Meta', row: i + 1, reason: 'created_time is ' + (created === null ? 'empty' : 'unreadable') + '.' });
      return;
    }
    leads.push({
      row: i + 1, id: id, created: created,
      form: at('form') || stripPrefix(at('form_id')) || '(no form name)',
      campaign: at('campaign'),
      organic: /^(1|true|yes)$/i.test(at('organic')),
      email: normEmail(at('email')), phone: normPhone(at('phone'), config.phone_digits),
      raw_phone: stripPrefix(at('phone')),
      name: at('name') || (at('first_name') + ' ' + at('last_name')).trim()
    });
  });
  if (!idx) {
    throw new Error('"' + TABS.META + '" is empty. Paste a Meta lead form download with its header row.');
  }
  counts.organic_known = idx.organic >= 0;
  return { leads: leads, counts: counts };
}

function readCrm_(rows, config, issues) {
  var first = 0;
  while (first < rows.length && isBlankRow_(rows[first])) {
    first++;
  }
  if (first >= rows.length) {
    throw new Error('"' + TABS.CRM + '" is empty. An empty CRM export would report every lead as missing.');
  }
  var idx = columns_(rows[first], CRM_ALIASES);
  if (idx.email < 0 && idx.phone < 0 && idx.mobile < 0) {
    throw new Error('The CRM export has no Email or Phone Number column.');
  }
  if (idx.created < 0) {
    throw new Error('The CRM export has no Create Date column. Without it, an old contact cannot be told from a new one.');
  }
  var maps = { lead_id: {}, email: {}, phone: {} };
  var info = { contacts: 0, oldest: null, newest: null, has_last_form: idx.last_form >= 0,
    has_phone: idx.phone >= 0 || idx.mobile >= 0, has_email: idx.email >= 0 };
  function add(map, key, contact) {
    if (key) {
      (map[key] = map[key] || []).push(contact);
    }
  }
  rows.slice(first + 1).forEach(function (row, i) {
    if (isBlankRow_(row)) {
      return;
    }
    function at(k) { return idx[k] < 0 ? '' : text_(row[idx[k]]); }
    var created = parseTime(at('created'), config.slash_date_order);
    var lastForm = parseTime(at('last_form'), config.slash_date_order);
    var rowNo = first + i + 2;
    if (created === null || isNaN(created) || (lastForm !== null && isNaN(lastForm))) {
      issues.push({ source: 'CRM', row: rowNo, reason: 'A date is empty or unreadable. The contact still counts as present.' });
      created = created === null || isNaN(created) ? null : created;
      lastForm = lastForm !== null && isNaN(lastForm) ? null : lastForm;
    }
    var c = { id: at('id') || 'row ' + rowNo, created: created, last_form: lastForm, owner: at('owner') };
    info.contacts++;
    if (created !== null) {
      info.oldest = info.oldest === null ? created : Math.min(info.oldest, created);
      info.newest = info.newest === null ? created : Math.max(info.newest, created);
    }
    add(maps.lead_id, stripPrefix(at('lead_id')), c);
    [at('email')].concat(at('more_emails').split(/[;,]/)).forEach(function (e) { add(maps.email, normEmail(e), c); });
    var p = normPhone(at('phone'), config.phone_digits);
    var mob = normPhone(at('mobile'), config.phone_digits);
    add(maps.phone, p, c);
    if (mob !== p) {
      add(maps.phone, mob, c);
    }
  });
  if (!info.contacts) {
    throw new Error('"' + TABS.CRM + '" has a header and no contacts. Every lead would be reported as missing.');
  }
  return { maps: maps, info: info };
}

function has_(map, key) {
  return key && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
}

/**
 * arrived        contact created around the lead, or a form submission recorded
 * already_in_crm contact is older than the lead and the export cannot say
 *                whether this enquiry reached it. Neutral: proves nothing.
 */
function judge_(lead, crm, config) {
  var by = 'lead_id';
  var found = has_(crm.maps.lead_id, lead.id);
  if (found) {
    return { status: 'arrived', by: by, contact: found[0] };
  }
  by = 'email';
  found = has_(crm.maps.email, lead.email);
  if (!found) {
    by = 'phone';
    found = has_(crm.maps.phone, lead.phone);
  }
  if (!found) {
    return { status: lead.email || lead.phone ? 'missing' : 'cannot_match', by: '', contact: null };
  }
  var best = null;
  var rank = { arrived: 0, arrived_late: 1, already_in_crm: 2, enquiry_not_recorded: 3 };
  found.forEach(function (c) {
    var status;
    if (c.last_form !== null && c.last_form >= lead.created - DAY) {
      status = 'arrived';
    }
    if (c.created !== null && c.created >= lead.created - DAY) {
      status = c.created > lead.created + config.late_after_days * DAY ? 'arrived_late' : 'arrived';
    }
    if (!status) {
      status = crm.info.has_last_form && c.created !== null ? 'enquiry_not_recorded' : 'already_in_crm';
    }
    if (!best || rank[status] < rank[best.status]) {
      best = { status: status, by: by, contact: c };
    }
  });
  return best;
}

var PATTERN_FIX = {
  never_arrives: 'No lead from this form has arrived. Connect the form (or its Page) in the CRM and check the field mapping.',
  stopped: 'This form was arriving and then stopped. Reconnect the integration and check Lead Access for the Page.',
  no_email_leads: 'Only leads without an email address are missing. Allow the CRM to create contacts without one, or make email a required question.',
  scattered: 'Some leads arrive and some do not. Open the sync errors for the listed leads and compare their answers with the field types.',
  too_few: 'Too few leads to read a pattern. Work the rows, then check again next week.',
  ok: 'Nothing to fix.'
};

function patternFor_(items, runLength) {
  var gone = items.filter(function (x) { return x.gap; });
  var here = items.filter(function (x) { return x.status === 'arrived'; });
  if (!gone.length) {
    return 'ok';
  }
  var emailHere = here.some(function (x) { return x.lead.email; });
  var noEmailHere = here.some(function (x) { return !x.lead.email; });
  if (emailHere && !noEmailHere && gone.every(function (x) { return !x.lead.email; })) {
    return 'no_email_leads';
  }
  if (!here.length) {
    return gone.length >= runLength ? 'never_arrives' : 'too_few';
  }
  var evidence = items.filter(function (x) { return x.gap || x.status === 'arrived'; });
  var run = 0;
  while (run < evidence.length && evidence[evidence.length - 1 - run].gap) {
    run++;
  }
  if (run >= runLength) {
    return 'stopped';
  }
  return 'scattered';
}

function nextStep_(f) {
  if (f.bucket === 'missing') {
    return 'Not in the CRM. Add the contact, assign an owner and reply today.' +
      (f.email ? '' : ' The lead left no email address, so use the phone number.');
  }
  if (f.bucket === 'enquiry_not_recorded') {
    return 'Already a contact, but this enquiry is not on the record. Tell ' + (f.owner || 'the contact owner') + '.';
  }
  return 'Created ' + f.days_late + ' days after the lead. Check whether anyone replied, and whether it was added by hand.';
}

function buildQueue(metaRows, crmRows, config) {
  if (metaRows.length > config.max_rows + 1 || crmRows.length > config.max_rows + 1) {
    throw new Error('More than ' + config.max_rows + ' rows in one tab. Use a shorter date range for the leads, or raise max_rows.');
  }
  var issues = [];
  var warnings = [];
  var meta = readMeta_(metaRows, config, issues);
  var crm = readCrm_(crmRows, config, issues);
  var cutoff = config.as_of_ms - config.grace_hours * HOUR;
  var tooRecent = 0;
  var counts = { arrived: 0, already_in_crm: 0, missing: 0, enquiry_not_recorded: 0, arrived_late: 0, cannot_match: 0 };
  var judged = [];

  meta.leads.sort(function (a, b) { return a.created - b.created || a.row - b.row; });
  meta.leads.forEach(function (lead) {
    if (lead.created > cutoff) {
      tooRecent++;
      return;
    }
    var j = judge_(lead, crm, config);
    counts[j.status]++;
    if (j.status === 'cannot_match') {
      issues.push({ source: 'Meta', row: lead.row, reason: 'No usable email or phone, so it cannot be matched. Look it up by hand.' });
      return;
    }
    judged.push({ lead: lead, status: j.status, by: j.by, contact: j.contact,
      gap: j.status === 'missing' || j.status === 'enquiry_not_recorded' });
  });

  /* one row per person per bucket, newest lead kept */
  var people = {};
  var findings = [];
  judged.forEach(function (x) {
    if (BUCKETS.indexOf(x.status) < 0) {
      return;
    }
    var l = x.lead;
    var keys = [];
    if (l.email) { keys.push(x.status + '|e|' + l.email); }
    if (l.phone) { keys.push(x.status + '|p|' + l.phone); }
    var f = null;
    keys.forEach(function (k) { f = f || has_(people, k); });
    if (!f) {
      f = { bucket: x.status, leads: 0 };
      findings.push(f);
    }
    keys.forEach(function (k) { people[k] = f; });
    f.leads++;
    f.lead_ms = l.created;
    f.lead_time = stamp(l.created);
    f.days_waiting = Math.floor((config.as_of_ms - l.created) / DAY);
    f.name = l.name || f.name || '';
    f.email = l.email || f.email || '';
    f.phone = l.raw_phone || f.phone || '';
    f.form = l.form;
    f.campaign = l.campaign;
    f.paid = !l.organic;
    f.lead_id = l.id;
    f.contact_id = x.contact ? x.contact.id : '';
    f.owner = x.contact ? x.contact.owner : '';
    f.matched_by = x.by;
    f.days_late = x.status === 'arrived_late' ? Math.floor((x.contact.created - l.created) / DAY) : null;
  });
  findings.sort(function (a, b) {
    return BUCKETS.indexOf(a.bucket) - BUCKETS.indexOf(b.bucket) || b.lead_ms - a.lead_ms ||
      (a.lead_id < b.lead_id ? -1 : 1);
  });
  var byBucket = {};
  BUCKETS.forEach(function (b) { byBucket[b] = 0; });
  findings.forEach(function (f, i) {
    f.rank = i + 1;
    f.next_step = nextStep_(f);
    delete f.lead_ms;
    byBucket[f.bucket]++;
  });

  /* pattern per form */
  var groups = {};
  judged.forEach(function (x) { (groups['f:' + x.lead.form] = groups['f:' + x.lead.form] || []).push(x); });
  var forms = Object.keys(groups).map(function (k) {
    var items = groups[k];
    function n(s) { return items.filter(function (x) { return x.status === s; }).length; }
    var arrived = items.filter(function (x) { return x.status === 'arrived'; });
    var pattern = patternFor_(items, config.run_length);
    return {
      form: items[0].lead.form, leads: items.length, arrived: arrived.length,
      missing: n('missing'), enquiry_not_recorded: n('enquiry_not_recorded'), arrived_late: n('arrived_late'),
      already_in_crm: n('already_in_crm'),
      last_arrival: arrived.length ? stamp(arrived[arrived.length - 1].lead.created) : '',
      pattern: pattern, fix: PATTERN_FIX[pattern]
    };
  });
  forms.sort(function (a, b) {
    return (b.missing + b.enquiry_not_recorded) - (a.missing + a.enquiry_not_recorded) || (a.form < b.form ? -1 : 1);
  });

  /* did everything stop at once? */
  var lastArrived = -1;
  judged.forEach(function (x, i) { if (x.status === 'arrived') { lastArrived = i; } });
  var since = judged.slice(lastArrived + 1).filter(function (x) { return x.gap; });
  var sinceForms = {};
  since.forEach(function (x) { sinceForms[x.lead.form] = true; });
  if (since.length >= config.run_length && Object.keys(sinceForms).length > 1) {
    warnings.push(lastArrived < 0
      ? 'No lead from any form has arrived. Check that the CRM export covers these dates before you blame the connection.'
      : 'Nothing from any form has arrived since ' + stamp(judged[lastArrived].lead.created) + '. Check the connection before the individual forms.');
  }
  if (config.as_of_from_clock) {
    warnings.push('as_of was empty, so the current time was used. If the CRM export is older than that, set as_of to the export time, or later leads will look missing.');
  }
  var newestJudged = judged.length ? judged[judged.length - 1].lead.created : null;
  if (newestJudged !== null && crm.info.newest !== null && crm.info.newest < newestJudged - DAY) {
    warnings.push('The newest contact in the CRM export (' + stamp(crm.info.newest) + ') is older than the newest lead checked. Either the CRM export is old or nothing is arriving.');
  }
  if (judged.length && crm.info.oldest !== null && crm.info.oldest >= judged[0].lead.created - DAY) {
    warnings.push('The CRM export holds no contact older than your first lead. If it was filtered by create date, people who were already contacts will look missing. Export all contacts.');
  }
  if (!crm.info.has_last_form) {
    warnings.push('No last form submission date in the CRM export, so ' + counts.already_in_crm + ' leads from existing contacts could not be checked.');
  }
  if (!crm.info.has_phone) {
    warnings.push('No phone column in the CRM export, so leads could only be matched by email.');
  }
  if (issues.length) {
    warnings.push(issues.length + ' row(s) need a look; see the data issues list.');
  }
  if (findings.length > config.max_output_rows) {
    warnings.push('Output shows the first ' + config.max_output_rows + ' of ' + findings.length + ' people.');
  }

  var paidMissing = judged.filter(function (x) { return x.status === 'missing' && !x.lead.organic; }).length;
  var summary = {
    as_of: stamp(config.as_of_ms),
    meta_rows: meta.counts.rows, test_leads: meta.counts.test, duplicate_leads: meta.counts.duplicate,
    too_recent: tooRecent, leads_judged: judged.length, crm_contacts: crm.info.contacts,
    leads_by_status: counts, by_bucket: byBucket, paid_leads_missing: paidMissing,
    cost_of_missing: config.cost_per_lead > 0 ? Math.round(paidMissing * config.cost_per_lead * 100) / 100 : null,
    matched_by_phone_only: judged.filter(function (x) { return x.by === 'phone'; }).length,
    data_issues: issues.length, warnings: warnings
  };
  return { summary: summary, forms: forms, findings: findings, data_issues: issues };
}

/* --------------------------------------------------------------- writing */

var FORM_HEADERS = ['Form', 'Leads', 'Arrived', 'Missing', 'Not recorded', 'Late', 'Already in CRM', 'Last arrival', 'Pattern', 'Fix'];
var OUTPUT_HEADERS = ['Rank', 'Bucket', 'Lead time (UTC)', 'Days waiting', 'Name', 'Email', 'Phone', 'Form', 'Campaign',
  'Paid', 'Leads', 'Contact ID', 'Owner', 'Matched by', 'Lead ID', 'Next step'];

/** Lead answers are typed by strangers. Never let one become a formula. */
function safeCell(v) {
  if (v === null || v === undefined) {
    return '';
  }
  return typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
}

function outputBlocks(result, config) {
  var s = result.summary;
  var c = s.leads_by_status;
  var head = [
    ['Meta lead form to CRM gap queue', 'as of ' + s.as_of + ' UTC'],
    ['Leads checked / too recent / test / repeated', [s.leads_judged, s.too_recent, s.test_leads, s.duplicate_leads].join(' / ')],
    ['CRM contacts read', s.crm_contacts],
    ['Arrived', c.arrived],
    ['Already in the CRM, not checkable', c.already_in_crm],
    ['Leads missing', c.missing + ' (' + s.by_bucket.missing + ' people)'],
    ['Enquiry not recorded', c.enquiry_not_recorded + ' (' + s.by_bucket.enquiry_not_recorded + ' people)'],
    ['Arrived late', c.arrived_late + ' (' + s.by_bucket.arrived_late + ' people)'],
    ['Paid leads missing', s.paid_leads_missing + (s.cost_of_missing === null ? '' : ', cost ' + s.cost_of_missing)],
    ['Warnings', s.warnings.join(' | ') || 'none']
  ];
  var forms = [FORM_HEADERS].concat(result.forms.map(function (f) {
    return [f.form, f.leads, f.arrived, f.missing, f.enquiry_not_recorded, f.arrived_late, f.already_in_crm, f.last_arrival, f.pattern, f.fix];
  }));
  var rows = [OUTPUT_HEADERS].concat(result.findings.slice(0, config.max_output_rows).map(function (f) {
    return [f.rank, f.bucket, f.lead_time, f.days_waiting, f.name, f.email, f.phone, f.form, f.campaign,
      f.paid ? 'yes' : 'no', f.leads, f.contact_id, f.owner, f.matched_by, f.lead_id, f.next_step];
  }));
  if (rows.length === 1) {
    rows = [['No gaps found', 'The check ran and read ' + s.leads_judged + ' leads.']];
  }
  var blocks = [head, forms, rows];
  if (result.data_issues.length) {
    blocks.push([['Data issues', 'Sheet row', 'Reason']].concat(result.data_issues.map(function (d) {
      return [d.source, d.row, d.reason];
    })));
  }
  return blocks.map(function (b) { return b.map(function (r) { return r.map(safeCell); }); });
}

function writeOutput_(ss, result, config) {
  var sheet = ss.getSheetByName(TABS.OUTPUT) || ss.insertSheet(TABS.OUTPUT);
  sheet.clear();
  var row = 1;
  outputBlocks(result, config).forEach(function (block) {
    sheet.getRange(row, 1, block.length, block[0].length).setValues(block);
    row += block.length + 1;
  });
}

/** Counts and form names only. No lead's name, email or phone leaves the Sheet. */
function renderTextSummary(result) {
  var s = result.summary;
  var lines = [
    'Meta lead form to CRM gap queue, as of ' + s.as_of + ' UTC',
    s.leads_judged + ' leads checked. People missing: ' + s.by_bucket.missing + '. Enquiry not recorded: ' +
      s.by_bucket.enquiry_not_recorded + '. Arrived late: ' + s.by_bucket.arrived_late + '.',
    ''
  ];
  result.forms.forEach(function (f) {
    lines.push(f.form + ': ' + f.leads + ' leads, ' + f.missing + ' missing, pattern ' + f.pattern + '. ' + f.fix);
  });
  if (s.warnings.length) {
    lines.push('', 'Warnings: ' + s.warnings.join(' | '));
  }
  lines.push('', 'Names and contact details are in the Output tab only.');
  return lines.join('\n');
}

if (typeof module !== 'undefined') {
  module.exports = { buildQueue: buildQueue, normaliseConfig: normaliseConfig, parseTime: parseTime, normPhone: normPhone,
    normEmail: normEmail, stripPrefix: stripPrefix, safeCell: safeCell, outputBlocks: outputBlocks,
    renderTextSummary: renderTextSummary, CONFIG_DEFAULTS: CONFIG_DEFAULTS };
}
