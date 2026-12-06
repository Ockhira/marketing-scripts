/**
 * HubSpot marketing-email deliverability regression queue
 * Ockhira Daily Automation Lab - 2026-10-08
 *
 * Compares a pasted current HubSpot marketing-email performance export with a
 * prior export. It lists the sends whose hard-bounce, soft-bounce,
 * spam-report or unsubscribe rate rose well above the prior baseline, sets
 * aside sends that are too recent or too small to judge, and says what to
 * check by hand. It never contacts HubSpot and never changes a list.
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

/** Accepted header names per field. The first match wins. */
var COLUMNS = {
  name: { required: true, aliases: ['Email name', 'Name', 'Email'] },
  sent_at: { required: true, aliases: ['Send date', 'Sent date', 'Publish date', 'Date sent', 'Date'] },
  sent: { required: true, aliases: ['Sent', 'Emails sent', 'Recipients'] },
  hard_bounce: { required: true, aliases: ['Hard bounced', 'Hard bounces', 'Hard bounce'] },
  unsubscribe: { required: true, aliases: ['Unsubscribed', 'Unsubscribes', 'Unsubscribe'] },
  soft_bounce: { required: false, aliases: ['Soft bounced', 'Soft bounces', 'Soft bounce'] },
  spam: { required: false, aliases: ['Spam reports', 'Spam report', 'Marked as spam'] },
  group: { required: false, aliases: ['Email type', 'Type', 'Subscription type'] }
};

var METRICS = [
  { key: 'hard_bounce', label: 'Hard bounce', pp: 'hard_bounce_min_pp',
    step: 'Check the audience for a recent import, a new form or an enriched list, then compare bounces by recipient domain in the Delivery tab.' },
  { key: 'soft_bounce', label: 'Soft bounce', pp: 'soft_bounce_min_pp',
    step: 'Soft bounces that persist can point to mailbox-provider throttling or content filtering. Check the Delivery tab by mailbox provider before changing the list.' },
  { key: 'spam', label: 'Spam report', pp: 'spam_min_pp',
    step: 'Review who this send went to and why they were on the list. Check consent source, cadence and whether the subscription type matches the message.' },
  { key: 'unsubscribe', label: 'Unsubscribe', pp: 'unsubscribe_min_pp',
    step: 'Compare audience, subject and cadence with the sends in the baseline. A jump usually follows a segment mismatch or a frequency change.' }
];

var CONFIG_DEFAULTS = {
  min_age_hours: 48,
  min_sent: 500,
  min_baseline_sent: 2000,
  min_events: 5,
  min_rate_ratio: 2,
  hard_bounce_min_pp: 0.5,
  soft_bounce_min_pp: 1,
  spam_min_pp: 0.05,
  unsubscribe_min_pp: 0.3,
  max_rows: 2000,
  as_of: '',
  email_recipient: ''
};

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Deliverability queue')
    .addItem('Build the queue from the Input tabs', 'runQueueOnInput')
    .addItem('Build the queue from the Fixtures tabs', 'runQueueOnFixtures')
    .addToUi();
}

function runQueueOnInput() {
  runQueue_(TABS.CURRENT, TABS.PRIOR);
}

function runQueueOnFixtures() {
  runQueue_(TABS.FIXTURES_CURRENT, TABS.FIXTURES_PRIOR);
}

function runQueue_(currentTab, priorTab) {
  var ss = SpreadsheetApp.getActive();
  var config = readConfig_(ss);
  var result = buildQueue(readTable_(ss, currentTab), readTable_(ss, priorTab), config, new Date());
  writeOutput_(ss, result, currentTab + ' vs ' + priorTab);
  if (config.email_recipient) {
    MailApp.sendEmail(
      config.email_recipient,
      'Deliverability queue: ' + result.summary.sends_flagged + ' sends flagged',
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
      config[key] = String(value instanceof Date ? value.toISOString() : value).trim();
    }
  });
  if (config.min_sent <= 0) {
    throw new Error('Config min_sent must be above zero.');
  }
  return config;
}

function round(n, places) {
  var f = Math.pow(10, places);
  return Math.round(n * f) / f;
}

function parseCount(value, label, rowNumber) {
  var raw = String(value === null || value === undefined ? '' : value).replace(/,/g, '').trim();
  if (raw === '') {
    return null;
  }
  var n = Number(raw);
  if (!isFinite(n) || n < 0) {
    throw new Error(label + ' on row ' + rowNumber + ' is not a count: "' + raw + '".');
  }
  return n;
}

/**
 * Parses a send date to a timestamp. A date with no time is read as the END
 * of that day, so a send is never treated as older than it may really be.
 */
function parseSendTime(value, rowNumber) {
  if (value instanceof Date) {
    return value.getTime();
  }
  var raw = String(value === null || value === undefined ? '' : value).trim();
  var m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(raw);
  if (!m) {
    throw new Error('Send date on row ' + rowNumber + ' is not an ISO date (YYYY-MM-DD): "' + raw + '".');
  }
  if (m[4] === undefined) {
    return Date.UTC(+m[1], +m[2] - 1, +m[3]) + 24 * 3600 * 1000;
  }
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
}

function locateColumns(headers, which) {
  var idx = {};
  Object.keys(COLUMNS).forEach(function (field) {
    var spec = COLUMNS[field];
    idx[field] = -1;
    spec.aliases.forEach(function (alias) {
      if (idx[field] < 0 && headers.indexOf(alias) >= 0) {
        idx[field] = headers.indexOf(alias);
      }
    });
    if (spec.required && idx[field] < 0) {
      throw new Error(which + ': missing required column for "' + field + '". Accepted headers: ' + spec.aliases.join(', ') + '.');
    }
  });
  return idx;
}

function readSends(table, which) {
  var idx = locateColumns(table.headers, which);
  var sends = table.rows.map(function (row, i) {
    var rowNumber = i + 2;
    var send = {
      name: String(row[idx.name]).trim(),
      sent_at: parseSendTime(row[idx.sent_at], rowNumber),
      sent: parseCount(row[idx.sent], which + ' Sent', rowNumber),
      group: idx.group >= 0 ? String(row[idx.group]).trim() : '',
      counts: {}
    };
    if (send.sent === null) {
      throw new Error(which + ' Sent on row ' + rowNumber + ' is empty.');
    }
    METRICS.forEach(function (m) {
      send.counts[m.key] = idx[m.key] >= 0 ? parseCount(row[idx[m.key]], which + ' ' + m.label, rowNumber) : null;
    });
    return send;
  });
  var reported = {};
  METRICS.forEach(function (m) { reported[m.key] = idx[m.key] >= 0; });
  return { sends: sends, reported: reported, hasGroup: idx.group >= 0 };
}

/** Pooled rate per metric across a set of sends, skipping blank cells. */
function pool(sends, key) {
  var events = 0;
  var sent = 0;
  sends.forEach(function (s) {
    if (s.counts[key] !== null) {
      events += s.counts[key];
      sent += s.sent;
    }
  });
  return { events: events, sent: sent, rate: sent > 0 ? (events / sent) * 100 : null };
}

function buildQueue(currentTable, priorTable, config, now) {
  var cur = readSends(currentTable, 'Current export');
  var pri = readSends(priorTable, 'Prior export');
  if (cur.sends.length > config.max_rows || pri.sends.length > config.max_rows) {
    throw new Error('An export has more than ' + config.max_rows + ' rows. That is above the tested limit; use the Python fallback.');
  }
  var asOf = config.as_of ? parseSendTime(config.as_of, 0) : (now instanceof Date ? now.getTime() : Number(now));
  var priorEligible = pri.sends.filter(function (s) { return s.sent >= config.min_sent; });

  var tooRecent = 0;
  var lowVolume = 0;
  var assessed = 0;
  var findings = [];
  var warnings = [];

  cur.sends.forEach(function (send) {
    var ageHours = (asOf - send.sent_at) / 3600000;
    if (ageHours < config.min_age_hours) {
      tooRecent++;
      return;
    }
    if (send.sent < config.min_sent) {
      lowVolume++;
      return;
    }
    assessed++;
    var comparator = 'prior export, all sends';
    var pool_ = priorEligible;
    if (cur.hasGroup && pri.hasGroup && send.group) {
      var sameGroup = priorEligible.filter(function (p) { return p.group === send.group; });
      var groupSent = sameGroup.reduce(function (t, p) { return t + p.sent; }, 0);
      if (groupSent >= config.min_baseline_sent) {
        pool_ = sameGroup;
        comparator = 'prior export, email type "' + send.group + '"';
      }
    }
    var flags = [];
    var excessTotal = 0;
    METRICS.forEach(function (m) {
      var events = send.counts[m.key];
      if (events === null || !cur.reported[m.key] || !pri.reported[m.key]) {
        return;
      }
      var base = pool(pool_, m.key);
      if (base.rate === null || base.sent < config.min_baseline_sent) {
        return;
      }
      var rate = (events / send.sent) * 100;
      var rise = rate - base.rate;
      var ratioOk = base.rate === 0 ? true : rate / base.rate >= config.min_rate_ratio;
      if (events >= config.min_events && rise >= config[m.pp] && ratioOk) {
        var excess = events - (base.rate / 100) * send.sent;
        excessTotal += excess;
        flags.push({
          metric: m.key,
          label: m.label,
          events: events,
          rate_pct: round(rate, 2),
          baseline_rate_pct: round(base.rate, 2),
          change_pp: round(rise, 2),
          excess_events: round(excess, 1),
          step: m.step
        });
      }
    });
    if (flags.length) {
      findings.push({
        email: send.name,
        sent_at: new Date(send.sent_at).toISOString().slice(0, 10),
        age_hours: Math.floor(ageHours),
        sent: send.sent,
        comparator: comparator,
        flags: flags,
        excess_events_total: round(excessTotal, 1)
      });
    }
  });

  findings.sort(function (a, b) {
    if (b.excess_events_total !== a.excess_events_total) {
      return b.excess_events_total - a.excess_events_total;
    }
    return a.email < b.email ? -1 : (a.email > b.email ? 1 : 0);
  });
  findings.forEach(function (f, i) { f.rank = i + 1; });

  var notReported = METRICS.filter(function (m) { return !cur.reported[m.key] || !pri.reported[m.key]; })
    .map(function (m) { return m.label; });
  if (notReported.length) {
    warnings.push('Not checked, column absent from an export (not treated as zero): ' + notReported.join(', ') + '.');
  }
  if (priorEligible.reduce(function (t, p) { return t + p.sent; }, 0) < config.min_baseline_sent) {
    warnings.push('The prior export holds fewer than ' + config.min_baseline_sent + ' sent emails above the volume floor, so no baseline was strong enough and nothing could be flagged.');
  }
  return {
    summary: {
      sends_in_current: cur.sends.length,
      sends_assessed: assessed,
      sends_too_recent: tooRecent,
      sends_low_volume: lowVolume,
      sends_flagged: findings.length,
      warnings: warnings
    },
    findings: findings
  };
}

/* --------------------------------------------------------------- writing */

var OUTPUT_HEADERS = [
  'Rank', 'Email', 'Send date', 'Age (hours)', 'Sent', 'Metric', 'Events', 'Rate %',
  'Baseline %', 'Change (pp)', 'Excess events', 'Compared with', 'Check by hand'
];

function flatRows_(result) {
  var rows = [];
  result.findings.forEach(function (f) {
    f.flags.forEach(function (g, i) {
      rows.push([i === 0 ? f.rank : '', i === 0 ? f.email : '', i === 0 ? f.sent_at : '', i === 0 ? f.age_hours : '',
        i === 0 ? f.sent : '', g.label, g.events, g.rate_pct, g.baseline_rate_pct, g.change_pp, g.excess_events,
        i === 0 ? f.comparator : '', g.step]);
    });
  });
  return rows;
}

function writeOutput_(ss, result, sourceLabel) {
  var sheet = ss.getSheetByName(TABS.OUTPUT);
  if (!sheet) {
    throw new Error('Missing the ' + TABS.OUTPUT + ' tab.');
  }
  sheet.clear();
  var s = result.summary;
  var header = [
    ['Deliverability regression queue', 'source: ' + sourceLabel],
    ['Sends in the current export', s.sends_in_current],
    ['Sends assessed', s.sends_assessed],
    ['Set aside, too recent to judge', s.sends_too_recent],
    ['Set aside, below the volume floor', s.sends_low_volume],
    ['Sends flagged', s.sends_flagged],
    ['Warnings', s.warnings.join(' | ') || 'none'],
    ['', '']
  ];
  sheet.getRange(1, 1, header.length, 2).setValues(header);
  var startRow = header.length + 1;
  sheet.getRange(startRow, 1, 1, OUTPUT_HEADERS.length).setValues([OUTPUT_HEADERS]);
  if (!result.findings.length) {
    sheet.getRange(startRow + 1, 1, 1, 2)
      .setValues([['', 'No send crossed the thresholds. The queue ran and assessed ' + s.sends_assessed + ' sends.']]);
    return;
  }
  var body = flatRows_(result);
  sheet.getRange(startRow + 1, 1, body.length, OUTPUT_HEADERS.length).setValues(body);
}

function renderTextSummary_(result) {
  var s = result.summary;
  var lines = [
    'Deliverability regression queue',
    'Sends assessed: ' + s.sends_assessed + ' (set aside: ' + s.sends_too_recent + ' too recent, ' + s.sends_low_volume + ' low volume)',
    'Sends flagged: ' + s.sends_flagged,
    ''
  ];
  result.findings.slice(0, 25).forEach(function (f) {
    lines.push('#' + f.rank + ' ' + f.email + ': ' + f.flags.map(function (g) { return g.label + ' ' + g.rate_pct + '% vs ' + g.baseline_rate_pct + '%'; }).join('; '));
  });
  return lines.join('\n');
}

if (typeof module !== 'undefined') {
  module.exports = {
    buildQueue: buildQueue,
    normaliseConfig: normaliseConfig,
    CONFIG_DEFAULTS: CONFIG_DEFAULTS,
    OUTPUT_HEADERS: OUTPUT_HEADERS
  };
}
