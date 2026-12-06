/**
 * Google Ads offline click-conversion pre-upload readiness queue
 * Ockhira Daily Automation Lab - 2026-09-19
 *
 * Reads a pasted Google Ads offline conversion upload file and reports, row by
 * row, which rows Google Ads will reject or silently drop. It never uploads
 * anything and never connects to a Google Ads account.
 *
 * All thresholds live on the Config tab. Nothing here is a magic number.
 */

var TABS = {
  CONFIG: 'Config',
  INPUT: 'Input',
  OUTPUT: 'Output',
  FIXTURES: 'Fixtures'
};

var REQUIRED_INPUT_COLUMNS = [
  'Google Click ID',
  'Conversion Name',
  'Conversion Time'
];

var OPTIONAL_INPUT_COLUMNS = [
  'Conversion Value',
  'Conversion Currency',
  'Order ID',
  'Click Time',
  'Email',
  'Phone Number'
];

var CONFIG_DEFAULTS = {
  account_time_zone_offset: '+05:30',
  gclid_max_age_days: 90,
  user_data_max_age_days: 63,
  min_click_age_hours: 6,
  expiry_warning_days: 7,
  expected_conversion_action_names: '',
  treat_zero_value_as_warning: true,
  max_rows: 5000,
  run_time_override: '',
  email_recipient: ''
};

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Offline conversion preflight')
    .addItem('Check the Input tab', 'runPreflightOnInput')
    .addItem('Check the Fixtures tab', 'runPreflightOnFixtures')
    .addToUi();
}

function runPreflightOnInput() {
  runPreflight_(TABS.INPUT);
}

function runPreflightOnFixtures() {
  runPreflight_(TABS.FIXTURES);
}

function runPreflight_(sourceTabName) {
  var ss = SpreadsheetApp.getActive();
  var config = readConfig_(ss);
  var table = readTable_(ss, sourceTabName);
  var result = evaluateUpload(table.headers, table.rows, config);
  writeOutput_(ss, result, sourceTabName);
  if (config.email_recipient) {
    MailApp.sendEmail(
      config.email_recipient,
      'Offline conversion preflight: ' + result.summary.blockers + ' blockers, ' +
        result.summary.warnings + ' warnings',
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
    } else if (typeof CONFIG_DEFAULTS[key] === 'boolean') {
      config[key] = (value === true || String(value).toUpperCase() === 'TRUE');
    } else {
      config[key] = String(value).trim();
    }
  });
  return config;
}

var TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})([+-]\d{2}:\d{2})$/;
var NAIVE_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/;
var CURRENCY_RE = /^[A-Z]{3}$/;
var E164_RE = /^\+[1-9]\d{7,14}$/;
var ACCENT_RE = /[^\x00-\x7F]/;

function parseTimestamp(value) {
  var raw = String(value === null || value === undefined ? '' : value).trim();
  if (!raw) {
    return { ok: false, code: 'missing', raw: raw };
  }
  var match = TIMESTAMP_RE.exec(raw);
  if (!match) {
    if (NAIVE_TIMESTAMP_RE.test(raw)) {
      return { ok: false, code: 'no_offset', raw: raw };
    }
    return { ok: false, code: 'unparseable', raw: raw };
  }
  var iso = match[1] + '-' + match[2] + '-' + match[3] + 'T' +
    match[4] + ':' + match[5] + ':' + match[6] + match[7];
  var ms = Date.parse(iso);
  if (isNaN(ms)) {
    return { ok: false, code: 'unparseable', raw: raw };
  }
  return { ok: true, ms: ms, offset: match[7], raw: raw };
}

function indexHeaders(headers) {
  var index = {};
  headers.forEach(function (h, i) {
    index[String(h).trim()] = i;
  });
  return index;
}

function cell(row, index, name) {
  if (index[name] === undefined) {
    return '';
  }
  var value = row[index[name]];
  return value === null || value === undefined ? '' : String(value).trim();
}

/**
 * The whole rule engine. Deterministic: same headers, rows and config produce
 * the same findings in the same order.
 */
function evaluateUpload(headers, rows, config) {
  var index = indexHeaders(headers);
  var missing = REQUIRED_INPUT_COLUMNS.filter(function (name) {
    return index[name] === undefined;
  });
  if (missing.length) {
    throw new Error(
      'Missing expected column(s): ' + missing.join(', ') +
      '. Paste the unmodified Google Ads upload template header row. ' +
      'A missing column is never treated as empty.'
    );
  }
  if (rows.length > config.max_rows) {
    throw new Error(
      'The file has ' + rows.length + ' rows, above the tested limit of ' +
      config.max_rows + '. Split the file or raise max_rows knowing the run is untested above it.'
    );
  }

  var now = config.run_time_override
    ? parseTimestamp(config.run_time_override)
    : { ok: true, ms: Date.now() };
  if (!now.ok) {
    throw new Error('Config run_time_override must use yyyy-mm-dd HH:mm:ss+HH:MM.');
  }
  var nowMs = now.ms;

  var expectedNames = config.expected_conversion_action_names
    ? config.expected_conversion_action_names.split(',').map(function (s) { return s.trim(); })
      .filter(function (s) { return s; })
    : [];

  var findings = [];
  var seenUploadKeys = {};
  var seenOrderIds = {};
  var earliestExpiryMs = null;

  for (var r = 0; r < rows.length; r++) {
    var rowNumber = r + 2; // header is row 1 on the sheet
    var row = rows[r];
    var add = function (severity, check, detail, rule, fix, evidence) {
      findings.push({
        row: rowNumber,
        severity: severity,
        check: check,
        detail: detail,
        rule: rule,
        fix: fix,
        evidence: evidence === undefined ? '' : String(evidence)
      });
    };

    var gclid = cell(row, index, 'Google Click ID');
    var email = cell(row, index, 'Email');
    var phone = cell(row, index, 'Phone Number');
    var name = cell(row, index, 'Conversion Name');
    var conversionTimeRaw = cell(row, index, 'Conversion Time');
    var clickTimeRaw = cell(row, index, 'Click Time');
    var valueRaw = cell(row, index, 'Conversion Value');
    var currency = cell(row, index, 'Conversion Currency');
    var orderId = cell(row, index, 'Order ID');

    var usesUserData = !gclid && (email || phone);

    /* --- identifier present --- */
    if (!gclid && !email && !phone) {
      add('BLOCKER', 'missing_identifier',
        'The row has no click identifier and no user-provided data, so Google Ads cannot attribute it to a click.',
        'A click conversion needs a click identifier, or hashed user-provided data for enhanced conversions for leads.',
        'Add the Google Click ID captured at form submission, or the hashed email or phone.');
    }
    if (gclid && /\s/.test(gclid)) {
      add('BLOCKER', 'identifier_whitespace',
        'The click identifier contains whitespace, which usually means a copy-paste or line-wrap artefact.',
        'Google Ads matches the identifier exactly as stored against the click.',
        'Re-export the column without wrapping and strip spaces, tabs and newlines.',
        gclid);
    }

    /* --- conversion action name --- */
    if (!name) {
      add('BLOCKER', 'conversion_name_missing',
        'The conversion action name is empty.',
        'Every uploaded row names the conversion action it belongs to.',
        'Fill the column with the action name exactly as it appears in the account.');
    } else if (expectedNames.length) {
      if (expectedNames.indexOf(name) === -1) {
        var caseMatch = null;
        for (var e = 0; e < expectedNames.length; e++) {
          if (expectedNames[e].toLowerCase() === name.toLowerCase()) {
            caseMatch = expectedNames[e];
            break;
          }
        }
        if (caseMatch) {
          add('BLOCKER', 'conversion_name_case_mismatch',
            'The name differs from the account only by case or spacing, which still fails the match.',
            'The conversion action name in the upload must match the name in the target account exactly.',
            'Replace it with "' + caseMatch + '".',
            name);
        } else {
          add('BLOCKER', 'conversion_name_unknown',
            'The name is not one of the conversion actions listed in Config.',
            'The upload must name an existing conversion action whose source is Import from clicks, in the account that owns the click.',
            'Check the spelling against the account, or add the name to Config if the action exists.',
            name);
        }
      }
    } else {
      add('WARNING', 'conversion_names_unverified',
        'Config lists no expected conversion action names, so the name could not be checked against the account.',
        'A name mismatch is one of the most common upload rejections.',
        'Paste the account’s Import-from-clicks action names into expected_conversion_action_names on Config.',
        name);
    }

    /* --- conversion time --- */
    var conv = parseTimestamp(conversionTimeRaw);
    if (!conv.ok) {
      if (conv.code === 'missing') {
        add('BLOCKER', 'conversion_time_missing', 'The conversion time is empty.',
          'Every uploaded row carries a conversion time.',
          'Add the conversion time as yyyy-mm-dd HH:mm:ss+HH:MM.');
      } else if (conv.code === 'no_offset') {
        add('BLOCKER', 'conversion_time_no_offset',
          'The conversion time carries no time-zone offset, so Google Ads cannot place it on a timeline.',
          'The documented format is yyyy-mm-dd HH:mm:ss+|-HH:mm, for example 2026-01-01 19:32:45-05:00.',
          'Append the offset, normally the account time zone ' + config.account_time_zone_offset + '.',
          conversionTimeRaw);
      } else {
        add('BLOCKER', 'conversion_time_unparseable',
          'The conversion time does not match the documented upload format.',
          'The documented format is yyyy-mm-dd HH:mm:ss+|-HH:mm.',
          'Reformat the column; a spreadsheet date cell often exports in a different shape.',
          conversionTimeRaw);
      }
    } else {
      if (conv.offset !== config.account_time_zone_offset) {
        add('WARNING', 'conversion_time_foreign_offset',
          'The offset differs from the account time zone in Config, so imported counts may not line up with the account’s reporting days.',
          'Google recommends using the same time zone as the Google Ads account so the conversion counts match.',
          'Convert to ' + config.account_time_zone_offset + ', or confirm the difference is intended.',
          conv.offset);
      }
      if (conv.ms > nowMs) {
        add('BLOCKER', 'conversion_time_in_future',
          'The conversion time is later than the moment of this check.',
          'A conversion cannot be reported before it has happened.',
          'Correct the timestamp, or check for a time-zone conversion error in the export.',
          conversionTimeRaw);
      }
    }

    /* --- click time relationships --- */
    var click = clickTimeRaw ? parseTimestamp(clickTimeRaw) : null;
    if (clickTimeRaw && click && !click.ok) {
      add('WARNING', 'click_time_unparseable',
        'The click time could not be read, so the age and ordering checks were skipped for this row.',
        'Click time is optional in the upload but is what makes the age checks possible here.',
        'Use yyyy-mm-dd HH:mm:ss+HH:MM, or clear the column.',
        clickTimeRaw);
    }
    if (click && click.ok) {
      if (conv.ok && conv.ms < click.ms) {
        add('BLOCKER', 'conversion_before_click',
          'The conversion time is earlier than the click time.',
          'The offline conversion cannot happen before the ad click.',
          'Check the time zones on both columns; Google suggests verifying the offset before shifting the conversion time.',
          clickTimeRaw + ' -> ' + conversionTimeRaw);
      }
      var clickAgeHours = (nowMs - click.ms) / 3600000;
      if (clickAgeHours < config.min_click_age_hours) {
        add('BLOCKER', 'click_too_recent',
          'The click is ' + clickAgeHours.toFixed(1) + ' hours old, below the minimum.',
          'A click uploaded less than ' + config.min_click_age_hours + ' hours after it happened is rejected; retry after that.',
          'Hold this row for the next upload rather than dropping it.',
          clickTimeRaw);
      }
      var maxAgeDays = usesUserData ? config.user_data_max_age_days : config.gclid_max_age_days;
      var clickAgeDays = (nowMs - click.ms) / 86400000;
      if (clickAgeDays > maxAgeDays) {
        add('BLOCKER', 'identifier_too_old',
          'The click is ' + clickAgeDays.toFixed(1) + ' days old, past the ' + maxAgeDays + '-day window.',
          usesUserData
            ? 'Conversions keyed to user-provided data are uploaded within ' + maxAgeDays + ' days of the click.'
            : 'Google keeps the click identifier for ' + maxAgeDays + ' days; older rows cannot be matched.',
          'This row cannot be recovered. Shorten the lag between the offline event and the upload.',
          clickTimeRaw);
      } else if (clickAgeDays > maxAgeDays - config.expiry_warning_days) {
        var daysLeft = maxAgeDays - clickAgeDays;
        add('WARNING', 'identifier_expiring_soon',
          'The click has about ' + daysLeft.toFixed(1) + ' days left before it can no longer be matched.',
          'The matching window is ' + maxAgeDays + ' days from the click.',
          'Upload this batch now rather than waiting for the next cycle.',
          clickTimeRaw);
        var expiryMs = click.ms + maxAgeDays * 86400000;
        if (earliestExpiryMs === null || expiryMs < earliestExpiryMs) {
          earliestExpiryMs = expiryMs;
        }
      }
    }

    /* --- value and currency --- */
    if (valueRaw !== '') {
      var value = Number(valueRaw);
      if (!isFinite(value)) {
        add('BLOCKER', 'value_not_numeric', 'The conversion value is not a number.',
          'The value is uploaded as a number, without currency symbols or thousands separators.',
          'Strip symbols and separators from the column.', valueRaw);
      } else if (value < 0) {
        add('BLOCKER', 'value_negative', 'The conversion value is negative.',
          'A conversion value is not negative; a refund is handled as a conversion adjustment instead.',
          'Remove the row and file a conversion adjustment for the refund.', valueRaw);
      } else if (value === 0 && config.treat_zero_value_as_warning) {
        add('WARNING', 'value_zero',
          'The conversion value is zero, which contributes nothing to value-based bidding.',
          'A zero-value row still counts as a conversion but carries no value signal.',
          'Confirm zero is intended rather than a missing join in the export.', valueRaw);
      }
      if (!currency) {
        add('BLOCKER', 'currency_missing', 'The row has a value but no currency.',
          'A conversion value is uploaded with its currency code.',
          'Add the three-letter currency code for the value.');
      }
    }
    if (currency && !CURRENCY_RE.test(currency)) {
      add('BLOCKER', 'currency_malformed',
        'The currency code is not three uppercase letters.',
        'Currency is a three-letter code such as USD or INR.',
        'Replace it with the uppercase three-letter code.', currency);
    }
    if (currency && valueRaw === '') {
      add('WARNING', 'currency_without_value',
        'The row has a currency but no value, so the currency does nothing.',
        'Currency is only meaningful alongside a conversion value.',
        'Add the value, or clear the currency cell.', currency);
    }

    /* --- user-provided data normalisation --- */
    if (email) {
      var emailProblems = [];
      if (email !== email.toLowerCase()) { emailProblems.push('it is not lowercase'); }
      if (/\s/.test(email)) { emailProblems.push('it contains whitespace'); }
      if (email.indexOf('@') === -1) { emailProblems.push('it has no @'); }
      if (email.indexOf('@') !== -1 && email.split('@').pop().indexOf('.') === -1) {
        emailProblems.push('the domain has no top-level domain');
      }
      if (email.indexOf('..') !== -1) { emailProblems.push('it contains consecutive dots'); }
      if (email.charAt(0) === '.' || email.charAt(email.length - 1) === '.') {
        emailProblems.push('it starts or ends with a dot');
      }
      if (ACCENT_RE.test(email)) { emailProblems.push('it contains accented or non-ASCII characters'); }
      if (emailProblems.length) {
        add('BLOCKER', 'email_not_normalised',
          'The email fails normalisation before hashing because ' + emailProblems.join(', ') + '.',
          'User-provided email is lowercased and trimmed, contains @ and a top-level domain, and has no consecutive, leading or trailing dots or accents, before it is hashed.',
          'Normalise the address, then hash it; do not upload it in this form.',
          email);
      }
    }
    if (phone && !E164_RE.test(phone)) {
      add('BLOCKER', 'phone_not_e164',
        'The phone number is not in E.164 form.',
        'User-provided phone numbers follow E.164: a plus sign, the country code, then digits only.',
        'Rewrite it as +<country code><number> with no spaces, brackets or dashes, then hash it.',
        phone);
    }

    /* --- duplication --- */
    if (gclid && name && conv.ok) {
      var key = gclid + '|' + name + '|' + conv.raw;
      if (seenUploadKeys[key]) {
        add('WARNING', 'duplicate_upload_key',
          'Row ' + seenUploadKeys[key] + ' has the same click identifier, conversion name and conversion time, so Google Ads will discard one of them.',
          'Conversions matching the same identifier, conversion name and conversion time combination are deduplicated during processing.',
          'Remove the duplicate, or vary the conversion time if these are genuinely two events.',
          key);
      } else {
        seenUploadKeys[key] = rowNumber;
      }
    }
    if (orderId) {
      if (seenOrderIds[orderId]) {
        add('WARNING', 'duplicate_order_id',
          'Row ' + seenOrderIds[orderId] + ' carries the same order ID.',
          'Rows sharing an order ID are not processed twice.',
          'Keep one row per order ID, or correct the join that repeated it.',
          orderId);
      } else {
        seenOrderIds[orderId] = rowNumber;
      }
    }
  }

  findings.sort(function (a, b) {
    if (a.row !== b.row) { return a.row - b.row; }
    if (a.severity !== b.severity) { return a.severity === 'BLOCKER' ? -1 : 1; }
    return a.check < b.check ? -1 : (a.check > b.check ? 1 : 0);
  });

  var blockedRows = {};
  var warnedRows = {};
  findings.forEach(function (f) {
    if (f.severity === 'BLOCKER') { blockedRows[f.row] = true; } else { warnedRows[f.row] = true; }
  });
  var blockedCount = Object.keys(blockedRows).length;

  return {
    findings: findings,
    summary: {
      rows_checked: rows.length,
      findings: findings.length,
      blockers: findings.filter(function (f) { return f.severity === 'BLOCKER'; }).length,
      warnings: findings.filter(function (f) { return f.severity === 'WARNING'; }).length,
      rows_with_blockers: blockedCount,
      rows_warned_only: Object.keys(warnedRows).filter(function (r) { return !blockedRows[r]; }).length,
      clean_rows: rows.length - blockedCount - Object.keys(warnedRows)
        .filter(function (r) { return !blockedRows[r]; }).length,
      percent_rows_blocked: rows.length ? Math.round((blockedCount / rows.length) * 1000) / 10 : 0,
      earliest_identifier_expiry: earliestExpiryMs === null
        ? '' : new Date(earliestExpiryMs).toISOString().slice(0, 10),
      checked_at_ms: nowMs
    }
  };
}

/* --------------------------------------------------------------- writing */

var OUTPUT_HEADERS = [
  'Input row', 'Severity', 'Check', 'What happens on upload', 'The rule', 'Offending value', 'Suggested fix'
];

function writeOutput_(ss, result, sourceTabName) {
  var sheet = ss.getSheetByName(TABS.OUTPUT);
  if (!sheet) {
    throw new Error('Missing the ' + TABS.OUTPUT + ' tab.');
  }
  sheet.clear();
  var s = result.summary;
  var header = [
    ['Offline conversion preflight', 'source: ' + sourceTabName, 'checked at: ' + new Date(s.checked_at_ms).toISOString()],
    ['Rows checked', s.rows_checked, ''],
    ['Rows that will be rejected', s.rows_with_blockers, s.percent_rows_blocked + '% of the file'],
    ['Rows with warnings only', s.rows_warned_only, ''],
    ['Rows with nothing flagged', s.clean_rows, ''],
    ['Earliest identifier expiry', s.earliest_identifier_expiry || 'none inside the warning window', ''],
    ['', '', '']
  ];
  sheet.getRange(1, 1, header.length, 3).setValues(header);
  var startRow = header.length + 1;
  sheet.getRange(startRow, 1, 1, OUTPUT_HEADERS.length).setValues([OUTPUT_HEADERS]);
  if (!result.findings.length) {
    sheet.getRange(startRow + 1, 1, 1, 2)
      .setValues([[': ', 'Nothing flagged in this file. The preflight ran and found no blockers or warnings.']]);
    return;
  }
  var body = result.findings.map(function (f) {
    return [f.row, f.severity, f.check, f.detail, f.rule, f.evidence, f.fix];
  });
  sheet.getRange(startRow + 1, 1, body.length, OUTPUT_HEADERS.length).setValues(body);
}

function renderTextSummary_(result) {
  var s = result.summary;
  var lines = [
    'Offline conversion preflight',
    'Rows checked: ' + s.rows_checked,
    'Rows that will be rejected: ' + s.rows_with_blockers + ' (' + s.percent_rows_blocked + '%)',
    'Rows with warnings only: ' + s.rows_warned_only,
    'Rows with nothing flagged: ' + s.clean_rows,
    ''
  ];
  result.findings.slice(0, 50).forEach(function (f) {
    lines.push('Row ' + f.row + ' [' + f.severity + '] ' + f.check + ': ' + f.detail);
  });
  if (result.findings.length > 50) {
    lines.push('... and ' + (result.findings.length - 50) + ' more in the Output tab.');
  }
  return lines.join('\n');
}

if (typeof module !== 'undefined') {
  module.exports = {
    evaluateUpload: evaluateUpload,
    normaliseConfig: normaliseConfig,
    parseTimestamp: parseTimestamp,
    CONFIG_DEFAULTS: CONFIG_DEFAULTS,
    OUTPUT_HEADERS: OUTPUT_HEADERS
  };
}
