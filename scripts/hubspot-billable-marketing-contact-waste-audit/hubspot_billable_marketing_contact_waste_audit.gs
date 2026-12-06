/**
 * Billable marketing-contact waste audit
 * Ockhira Daily Automation Lab - 2026-11-26
 *
 * Reads one pasted HubSpot contact export and lists the contacts you are
 * billed for as marketing contacts that can never receive marketing email:
 * hard-bounced, unsubscribed from all email, or with no usable address.
 * Contacts already set to drop out at the next update date are counted, not
 * re-listed as work. Contacts flagged as ad-audience members are held for
 * review, because a non-marketing contact stops syncing to ad audiences.
 *
 * It never contacts HubSpot and never changes a marketing status. It reports;
 * a person sets contacts as non-marketing in HubSpot.
 * All thresholds and options live on the Config tab.
 */

var TABS = {
  CONFIG: 'Config',
  INPUT: 'Input',
  OUTPUT: 'Output',
  FIXTURES: 'Fixtures'
};

var COLUMN_ALIASES = {
  id: ['Record ID', 'Contact ID', 'ID', 'hs_object_id'],
  email: ['Email', 'Email Address', 'email'],
  status: ['Marketing contact status', 'Marketing Contact Status', 'hs_marketable_status'],
  until_next: ['Marketing contact until next update', 'Marketing Contact Until Next Update', 'hs_marketable_until_renewal'],
  unsubscribed: ['Unsubscribed from all email', 'Unsubscribed From All Email', 'hs_email_optout'],
  hard_bounce: ['Email hard bounce reason', 'Email Hard Bounce Reason', 'hs_email_hard_bounce_reason_enum', 'hs_email_hard_bounce_reason'],
  stage: ['Lifecycle Stage', 'Lifecycle stage', 'lifecyclestage'],
  status_source: ['Marketing contact status source type', 'Marketing Contact Status Source Type', 'hs_marketable_reason_type']
};

var CONFIG_DEFAULTS = {
  as_of: '',
  next_update_date: '',
  ad_audience_column: 'In ad audience',
  treat_no_email_as_waste: 1,
  marketing_contact_tier: 0,
  cost_per_contact_per_month: 0,
  max_rows: 20000,
  max_output_rows: 500,
  email_recipient: ''
};

var BUCKETS = ['ad_audience_review', 'set_non_marketing', 'no_usable_email', 'already_flipping', 'flipping_to_marketing'];
var MS_PER_DAY = 86400000;
var EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Marketing-contact audit')
    .addItem('Audit the Input tab', 'runAuditOnInput')
    .addItem('Audit the Fixtures tab', 'runAuditOnFixtures')
    .addToUi();
}

function runAuditOnInput() {
  runAudit_(TABS.INPUT);
}

function runAuditOnFixtures() {
  runAudit_(TABS.FIXTURES);
}

function runAudit_(tabName) {
  var ss = SpreadsheetApp.getActive();
  var tz = ss.getSpreadsheetTimeZone();
  var supplied = readConfig_(ss, tz);
  if (!supplied.as_of) {
    supplied.as_of = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
    supplied.as_of_from_clock = true;
  }
  var config = normaliseConfig(supplied);
  var table = readTable_(ss, tabName, tz);
  var result = buildAudit(table, config);
  writeOutput_(ss, result, tabName, config);
  if (config.email_recipient) {
    var s = result.summary;
    MailApp.sendEmail(
      config.email_recipient,
      'Marketing-contact audit: ' + s.recommended_non_marketing + ' to set non-marketing, ' + s.by_bucket.ad_audience_review + ' to review',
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

/** Returns 'marketing', 'non_marketing', '' for blank, or null for a value it cannot read. */
function parseStatus(raw) {
  var n = norm(raw);
  if (!n) {
    return '';
  }
  if (n === 'marketingcontact' || n === 'marketing' || n === 'true' || n === 'yes') {
    return 'marketing';
  }
  if (n === 'nonmarketingcontact' || n === 'nonmarketing' || n === 'false' || n === 'no') {
    return 'non_marketing';
  }
  return null;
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

/** A hard-bounce reason column is set when it holds any value that is not an explicit no. */
function parseBounce(raw) {
  var n = norm(raw);
  return !(n === '' || n === 'false' || n === 'no' || n === '0' || n === 'none');
}

function parseDate(raw) {
  var text = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!text) {
    return null;
  }
  var m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/.exec(text);
  if (!m) {
    return NaN;
  }
  var y = Number(m[1]);
  var mo = Number(m[2]);
  var d = Number(m[3]);
  var ms = Date.UTC(y, mo - 1, d);
  var check = new Date(ms);
  if (mo < 1 || mo > 12 || check.getUTCDate() !== d) {
    return NaN;
  }
  return ms;
}

function formatDate(ms) {
  return ms === null || ms === undefined ? '' : new Date(ms).toISOString().slice(0, 10);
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
  config.as_of_from_clock = !!(supplied && supplied.as_of_from_clock);
  if (!config.as_of) {
    throw new Error('No as_of date. Set as_of on the Config tab, or run from the sheet menu.');
  }
  config.as_of_ms = parseDate(config.as_of);
  if (config.as_of_ms === null || isNaN(config.as_of_ms)) {
    throw new Error('Config as_of must be a date like 2026-11-26.');
  }
  config.next_update_ms = null;
  if (config.next_update_date) {
    config.next_update_ms = parseDate(config.next_update_date);
    if (isNaN(config.next_update_ms)) {
      throw new Error('Config next_update_date must be a date like 2026-12-01.');
    }
    if (config.next_update_ms < config.as_of_ms) {
      throw new Error('Config next_update_date is before as_of. Set it to the coming update date.');
    }
  }
  return config;
}

function findColumns(headers, config) {
  var idx = {};
  Object.keys(COLUMN_ALIASES).forEach(function (key) {
    idx[key] = -1;
    COLUMN_ALIASES[key].forEach(function (alias) {
      if (idx[key] < 0 && headers.indexOf(alias) >= 0) {
        idx[key] = headers.indexOf(alias);
      }
    });
  });
  idx.ad_flag = config.ad_audience_column ? headers.indexOf(config.ad_audience_column) : -1;
  if (idx.status < 0) {
    throw new Error('No marketing contact status column. Expected one of: ' + COLUMN_ALIASES.status.join(', ') + '.');
  }
  if (idx.email < 0 && idx.unsubscribed < 0 && idx.hard_bounce < 0) {
    throw new Error('No column that can show a contact is unreachable. Add at least one of: ' +
      COLUMN_ALIASES.email.concat(COLUMN_ALIASES.unsubscribed, COLUMN_ALIASES.hard_bounce).join(', ') + '.');
  }
  return idx;
}

function cell(row, i) {
  return i < 0 ? '' : String(row[i] === null || row[i] === undefined ? '' : row[i]).trim();
}

function nextStepFor(f) {
  switch (f.bucket) {
    case 'ad_audience_review':
      return 'Cannot receive marketing email (' + f.reasons.join(', ') + ') but is flagged as an ad-audience member. Setting it non-marketing stops it syncing to ad audiences: keep it if the audience is worth the seat, otherwise set it non-marketing.';
    case 'set_non_marketing':
      return 'Can never receive marketing email (' + f.reasons.join(', ') + '). Set as non-marketing before the update date.';
    case 'no_usable_email':
      return 'Marketing contact with ' + (f.reasons.indexOf('malformed_email') >= 0 ? 'a malformed' : 'no') + ' email address. Fix the address if you know it, or set it non-marketing; check your ad audiences first if the ad flag column was not exported.';
    case 'already_flipping':
      return 'Already set to become non-marketing at the next update date. No action; counted in the projection.';
    case 'flipping_to_marketing':
      return 'Non-marketing today but set to become marketing at the next update date. Confirm that was intended: it adds a billed contact.';
    default:
      return '';
  }
}

function buildAudit(table, config) {
  var idx = findColumns(table.headers, config);
  if (table.rows.length > config.max_rows) {
    throw new Error('The export has ' + table.rows.length + ' rows, more than the ' + config.max_rows +
      ' this template is tested to. Export marketing contacts only, or split the export.');
  }
  var counts = { rows_read: table.rows.length, marketing: 0, non_marketing: 0, reachable_marketing: 0, data_issues: 0 };
  var findings = [];
  var issues = [];
  var seen = {};
  var unknownFlags = 0;

  table.rows.forEach(function (row, i) {
    var rowNumber = i + 2;
    var id = cell(row, idx.id) || ('row ' + rowNumber);
    function issue(reason) {
      counts.data_issues++;
      issues.push({ record_id: id, row: rowNumber, reason: reason });
    }
    if (idx.id >= 0 && cell(row, idx.id)) {
      if (seen[id]) {
        issue('Record ID appears more than once; only the first row was audited.');
        return;
      }
      seen[id] = true;
    }
    var status = parseStatus(cell(row, idx.status));
    if (status === '' || status === null) {
      issue('Marketing contact status is ' + (status === '' ? 'empty' : 'unreadable ("' + cell(row, idx.status) + '")') + '.');
      return;
    }
    var untilRaw = cell(row, idx.until_next);
    var until = parseStatus(untilRaw);
    if (until === null) {
      issue('Marketing contact until next update is unreadable ("' + untilRaw + '").');
      return;
    }
    var unsub = parseFlag(cell(row, idx.unsubscribed));
    var adFlag = parseFlag(cell(row, idx.ad_flag));
    if (unsub === null) {
      issue('Unsubscribed from all email is unreadable ("' + cell(row, idx.unsubscribed) + '").');
      return;
    }
    if (adFlag === null) {
      unknownFlags++;
      adFlag = true;
    }
    var email = cell(row, idx.email);
    var reasons = [];
    if (idx.hard_bounce >= 0 && parseBounce(cell(row, idx.hard_bounce))) {
      reasons.push('hard_bounced');
    }
    if (unsub) {
      reasons.push('unsubscribed_all');
    }
    var noEmail = false;
    if (idx.email >= 0) {
      if (!email) {
        noEmail = true;
        reasons.push('no_email');
      } else if (!EMAIL_PATTERN.test(email)) {
        noEmail = true;
        reasons.push('malformed_email');
      }
    }

    var f = {
      record_id: id,
      email: email,
      marketing_status: status,
      until_next_update: until,
      lifecycle_stage: cell(row, idx.stage),
      status_source: cell(row, idx.status_source),
      ad_audience_flag: adFlag,
      reasons: reasons
    };

    if (status === 'non_marketing') {
      counts.non_marketing++;
      if (until === 'marketing') {
        f.bucket = 'flipping_to_marketing';
        findings.push(f);
      }
      return;
    }
    counts.marketing++;
    if (until === 'non_marketing') {
      f.bucket = 'already_flipping';
      findings.push(f);
      return;
    }
    var hardReason = reasons.indexOf('hard_bounced') >= 0 || reasons.indexOf('unsubscribed_all') >= 0;
    var wasteByEmail = noEmail && config.treat_no_email_as_waste;
    if (!hardReason && !wasteByEmail) {
      counts.reachable_marketing++;
      return;
    }
    if (adFlag) {
      f.bucket = 'ad_audience_review';
    } else if (hardReason) {
      f.bucket = 'set_non_marketing';
    } else {
      f.bucket = 'no_usable_email';
    }
    findings.push(f);
  });

  findings.sort(function (a, b) {
    var pa = BUCKETS.indexOf(a.bucket);
    var pb = BUCKETS.indexOf(b.bucket);
    if (pa !== pb) {
      return pa - pb;
    }
    return a.record_id < b.record_id ? -1 : (a.record_id > b.record_id ? 1 : 0);
  });
  findings.forEach(function (f, i) {
    f.rank = i + 1;
    f.next_step = nextStepFor(f);
  });

  var byBucket = {};
  BUCKETS.forEach(function (b) { byBucket[b] = 0; });
  findings.forEach(function (f) { byBucket[f.bucket]++; });

  var recommended = byBucket.set_non_marketing;
  var projectedNoAction = counts.marketing - byBucket.already_flipping + byBucket.flipping_to_marketing;
  var projectedRecommended = projectedNoAction - recommended;
  var projectedAll = projectedRecommended - byBucket.no_usable_email;

  var warnings = [];
  if (config.as_of_from_clock) {
    warnings.push('as_of was empty, so today\'s date was used. Set as_of to the export date for a result you can reproduce.');
  }
  if (config.next_update_ms === null) {
    warnings.push('next_update_date is empty, so the audit cannot say how many days are left. Find the date in your HubSpot account\'s marketing-contact settings.');
  }
  if (idx.ad_flag < 0) {
    warnings.push('No "' + config.ad_audience_column + '" column, so no contact was held for ad-audience review. Contacts in synced ad audiences stop syncing once they are non-marketing; export a membership flag before acting on set_non_marketing.');
  }
  if (unknownFlags) {
    warnings.push(unknownFlags + ' ad-audience flag value(s) were unreadable and were treated as members, so those contacts are held for review.');
  }
  if (idx.until_next < 0) {
    warnings.push('No Marketing contact until next update column: contacts already set to drop out may be listed again as work.');
  }
  if (idx.hard_bounce < 0) {
    warnings.push('No hard-bounce column: hard-bounced contacts are only caught if they are also unsubscribed or have no address.');
  }
  if (idx.unsubscribed < 0) {
    warnings.push('No Unsubscribed from all email column: unsubscribed contacts are not detected.');
  }
  if (idx.email < 0) {
    warnings.push('No Email column: contacts without an address are not detected.');
  }
  if (!config.treat_no_email_as_waste) {
    warnings.push('treat_no_email_as_waste is 0, so contacts with no usable address are not listed.');
  }
  if (counts.data_issues) {
    warnings.push(counts.data_issues + ' row(s) set aside; see the data issues list.');
  }
  if (findings.length > config.max_output_rows) {
    warnings.push('Output shows the first ' + config.max_output_rows + ' of ' + findings.length + ' rows.');
  }

  var tier = config.marketing_contact_tier || null;
  var price = config.cost_per_contact_per_month || null;
  var summary = {
    as_of: formatDate(config.as_of_ms),
    next_update_date: formatDate(config.next_update_ms),
    days_to_update: config.next_update_ms === null ? null : Math.round((config.next_update_ms - config.as_of_ms) / MS_PER_DAY),
    rows_read: counts.rows_read,
    marketing_contacts: counts.marketing,
    non_marketing_contacts: counts.non_marketing,
    reachable_marketing: counts.reachable_marketing,
    data_issues: counts.data_issues,
    recommended_non_marketing: recommended,
    by_bucket: byBucket,
    projected_marketing_if_no_action: projectedNoAction,
    projected_marketing_after_recommended: projectedRecommended,
    projected_marketing_after_all_listed: projectedAll,
    tier: tier,
    over_tier_if_no_action: tier === null ? null : Math.max(0, projectedNoAction - tier),
    over_tier_after_recommended: tier === null ? null : Math.max(0, projectedRecommended - tier),
    monthly_saving_recommended: price === null ? null : Math.round(recommended * price * 100) / 100,
    warnings: warnings
  };
  return { summary: summary, findings: findings, data_issues: issues };
}

/* --------------------------------------------------------------- writing */

var OUTPUT_HEADERS = [
  'Rank', 'Bucket', 'Record ID', 'Email', 'Status now', 'At next update', 'Reasons',
  'Ad-audience flag', 'Lifecycle stage', 'Status source', 'Next step'
];

function blank_(v) {
  return v === null || v === undefined ? '' : v;
}

function bucketText_(b) {
  return BUCKETS.map(function (k) { return k + ': ' + b[k]; }).join(', ');
}

function writeOutput_(ss, result, sourceLabel, config) {
  var sheet = ss.getSheetByName(TABS.OUTPUT);
  if (!sheet) {
    throw new Error('Missing the ' + TABS.OUTPUT + ' tab.');
  }
  sheet.clear();
  var s = result.summary;
  var header = [
    ['Billable marketing-contact waste audit', 'source: ' + sourceLabel + ', as of ' + s.as_of],
    ['Next update date', s.next_update_date ? s.next_update_date + ' (' + s.days_to_update + ' days)' : 'not set'],
    ['Rows read / marketing / non-marketing', s.rows_read + ' / ' + s.marketing_contacts + ' / ' + s.non_marketing_contacts],
    ['Set non-marketing (cannot receive marketing email)', s.recommended_non_marketing],
    ['Listed by bucket', bucketText_(s.by_bucket)],
    ['Marketing contacts at next update: no action / after recommended / after all listed',
      s.projected_marketing_if_no_action + ' / ' + s.projected_marketing_after_recommended + ' / ' + s.projected_marketing_after_all_listed],
    ['Over tier: no action / after recommended', s.tier === null ? 'tier not set' : s.over_tier_if_no_action + ' / ' + s.over_tier_after_recommended + ' (tier ' + s.tier + ')'],
    ['Monthly saving from recommended changes', s.monthly_saving_recommended === null ? 'price not set' : s.monthly_saving_recommended],
    ['Data issues', s.data_issues],
    ['Warnings', s.warnings.join(' | ') || 'none'],
    ['', '']
  ];
  sheet.getRange(1, 1, header.length, 2).setValues(header);
  var startRow = header.length + 1;
  sheet.getRange(startRow, 1, 1, OUTPUT_HEADERS.length).setValues([OUTPUT_HEADERS]);
  var body = result.findings.slice(0, config.max_output_rows).map(function (f) {
    return [f.rank, f.bucket, f.record_id, f.email, f.marketing_status, blank_(f.until_next_update),
      f.reasons.join(', '), f.ad_audience_flag ? 'yes' : '', f.lifecycle_stage, f.status_source, f.next_step];
  });
  if (!body.length) {
    sheet.getRange(startRow + 1, 1, 1, 2)
      .setValues([['', 'No billed marketing contact is unreachable. The check ran and read ' + s.rows_read + ' rows.']]);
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
    'Billable marketing-contact waste audit, as of ' + s.as_of + (s.next_update_date ? '; next update ' + s.next_update_date + ' (' + s.days_to_update + ' days)' : ''),
    'Set non-marketing: ' + s.recommended_non_marketing + '. Ad-audience review: ' + s.by_bucket.ad_audience_review +
      '. No usable email: ' + s.by_bucket.no_usable_email + '. Already flipping: ' + s.by_bucket.already_flipping + '.',
    'Marketing contacts at next update: ' + s.projected_marketing_if_no_action + ' with no action, ' + s.projected_marketing_after_recommended + ' after the recommended changes.',
    ''
  ];
  result.findings.slice(0, 25).forEach(function (f) {
    lines.push('#' + f.rank + ' ' + f.bucket + ' ' + f.record_id + ' (' + f.reasons.join(', ') + ')');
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
    buildAudit: buildAudit,
    normaliseConfig: normaliseConfig,
    parseStatus: parseStatus,
    CONFIG_DEFAULTS: CONFIG_DEFAULTS,
    OUTPUT_HEADERS: OUTPUT_HEADERS,
    BUCKETS: BUCKETS
  };
}
