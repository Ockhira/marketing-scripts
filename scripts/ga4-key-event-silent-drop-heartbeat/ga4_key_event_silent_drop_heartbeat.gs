/**
 * GA4 key event silent-drop heartbeat
 * Ockhira Daily Automation Lab - 2026-10-29
 *
 * Reads daily event counts and sessions for the key events named on the Config
 * tab, either from the GA4 Data API (the AnalyticsData advanced service) or
 * from a pasted table, and reports every key event that has gone silent or
 * fallen far below its own usual level while traffic held. Each recent day is
 * compared with the median of the same weekday in the baseline window. It only
 * reads GA4 and writes this sheet. It never changes a tag, a property or a
 * key event setting.
 *
 * Every run writes a heartbeat line, including runs that find nothing, so a
 * missing line means the check broke rather than that all was well.
 *
 * All thresholds live on the Config tab. Nothing here is a magic number.
 */

var TABS = {
  CONFIG: 'Config',
  INPUT: 'Input',
  OUTPUT: 'Output',
  FIXTURES: 'Fixtures',
  LOG: 'Log'
};

var SESSIONS_KEY = '(sessions)';
var FIXTURE_AS_OF = '2026-10-29';
var INPUT_HEADERS = ['date', 'event_name', 'event_count'];
var TRIGGER_HANDLER = 'runScheduledCheck';

var CONFIG_DEFAULTS = {
  data_source: 'api',
  ga4_property_id: '',
  key_events: '',
  baseline_days: 28,
  recent_days: 2,
  latest_day_offset: 2,
  drop_pct: 70,
  min_baseline_daily: 5,
  sessions_held_pct: 80,
  trigger_hour: 7,
  max_events: 25,
  email_recipient: '',
  as_of_date: ''
};

var STATUS_ORDER = ['SILENT', 'DROP', 'NOT_SEEN', 'THIN_BASELINE', 'NO_DATA', 'OK'];

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Key event heartbeat')
    .addItem('Run the check now (uses Config data source)', 'runCheckNow')
    .addItem('Run the check on the Fixtures tab', 'runCheckOnFixtures')
    .addSeparator()
    .addItem('Install the daily trigger', 'installDailyTrigger')
    .addItem('Remove the daily trigger', 'removeDailyTrigger')
    .addToUi();
}

function runCheckNow() {
  runCheck_(null, false);
}

function runScheduledCheck() {
  runCheck_(null, true);
}

function runCheckOnFixtures() {
  runCheck_(TABS.FIXTURES, false);
}

function runCheck_(forcedTab, scheduled) {
  var ss = SpreadsheetApp.getActive();
  var config = readConfig_(ss);
  var table;
  var asOf;
  var sourceLabel;
  if (forcedTab) {
    table = readTable_(ss, forcedTab);
    config.as_of_date = FIXTURE_AS_OF;
    asOf = FIXTURE_AS_OF;
    sourceLabel = forcedTab + ' tab';
  } else {
    asOf = config.as_of_date || todayInScriptZone_();
    if (config.data_source === 'input_tab') {
      table = readTable_(ss, TABS.INPUT);
      sourceLabel = 'Input tab';
    } else if (config.data_source === 'api') {
      var win = windowFor(asOf, config);
      table = fetchTableFromApi_(config, win);
      sourceLabel = 'GA4 Data API, property ' + config.ga4_property_id;
    } else {
      throw new Error('Config data_source must be "api" or "input_tab", not "' + config.data_source + '".');
    }
  }
  var rows = rowsFromTable(table);
  var result = checkKeyEvents(rows, config, asOf);
  result.summary.source = sourceLabel;
  writeOutput_(ss, result);
  appendLog_(ss, result, scheduled);
  if (config.email_recipient) {
    MailApp.sendEmail(config.email_recipient, subjectFor_(result), renderTextSummary_(result));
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
  for (var i = 0; i < values.length; i++) {
    var key = String(values[i][0]).trim();
    if (key && key !== 'setting' && key !== 'key') supplied[key] = values[i][1];
  }
  return normaliseConfig(supplied);
}

function readTable_(ss, tabName) {
  var sheet = ss.getSheetByName(tabName);
  if (!sheet) throw new Error('Missing the ' + tabName + ' tab.');
  var values = sheet.getDataRange().getValues();
  if (values.length < 2) {
    throw new Error('The ' + tabName + ' tab holds no data rows. Paste a table with the headers ' + INPUT_HEADERS.join(', ') + '.');
  }
  var out = [];
  for (var r = 0; r < values.length; r++) {
    out.push(values[r].map(function (cell) {
      if (cell instanceof Date) {
        return Utilities.formatDate(cell, 'UTC', 'yyyy-MM-dd');
      }
      return cell;
    }));
  }
  return { headers: out[0].map(String), rows: out.slice(1) };
}

function todayInScriptZone_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

/* ---------------------------------------------------------- GA4 Data API */

function fetchTableFromApi_(config, win) {
  if (!config.ga4_property_id) throw new Error('Set ga4_property_id on the Config tab (digits only).');
  var names = eventList(config);
  if (!names.length) throw new Error('List at least one key event name in key_events on the Config tab.');
  if (typeof AnalyticsData === 'undefined') {
    throw new Error('The AnalyticsData advanced service is not enabled. In the Apps Script editor choose Services, add Google Analytics Data API, then save.');
  }
  var property = 'properties/' + String(config.ga4_property_id).replace(/\D/g, '');
  var range = [{ startDate: win.baseline_start, endDate: win.recent_end }];

  var events = AnalyticsData.Properties.runReport({
    dateRanges: range,
    dimensions: [{ name: 'date' }, { name: 'eventName' }],
    metrics: [{ name: 'eventCount' }],
    dimensionFilter: { filter: { fieldName: 'eventName', inListFilter: { values: names } } },
    limit: 100000
  }, property);
  var sessions = AnalyticsData.Properties.runReport({
    dateRanges: range,
    dimensions: [{ name: 'date' }],
    metrics: [{ name: 'sessions' }],
    limit: 100000
  }, property);

  if (events.rowCount && events.rows && events.rows.length < events.rowCount) {
    throw new Error('The Data API returned ' + events.rows.length + ' of ' + events.rowCount + ' event rows. Reduce key_events or baseline_days.');
  }
  var rows = [];
  (events.rows || []).forEach(function (row) {
    rows.push([apiDate_(row.dimensionValues[0].value), row.dimensionValues[1].value, row.metricValues[0].value]);
  });
  (sessions.rows || []).forEach(function (row) {
    rows.push([apiDate_(row.dimensionValues[0].value), SESSIONS_KEY, row.metricValues[0].value]);
  });
  return { headers: INPUT_HEADERS.slice(), rows: rows };
}

function apiDate_(yyyymmdd) {
  var s = String(yyyymmdd);
  return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
}

/* ------------------------------------------------------- pure engine */

function normaliseConfig(supplied) {
  var cfg = {};
  Object.keys(CONFIG_DEFAULTS).forEach(function (key) {
    var value = supplied && supplied[key] !== undefined && supplied[key] !== '' ? supplied[key] : CONFIG_DEFAULTS[key];
    cfg[key] = typeof CONFIG_DEFAULTS[key] === 'number' ? Number(value) : String(value).trim();
    if (typeof CONFIG_DEFAULTS[key] === 'number' && isNaN(cfg[key])) {
      throw new Error('Config ' + key + ' must be a number.');
    }
  });
  if (cfg.recent_days < 1 || cfg.recent_days > 7) throw new Error('Config recent_days must be between 1 and 7.');
  if (cfg.baseline_days < 14) throw new Error('Config baseline_days must be at least 14, so each weekday appears twice.');
  if (cfg.latest_day_offset < 1) throw new Error('Config latest_day_offset must be at least 1: today is never complete.');
  if (cfg.drop_pct <= 0 || cfg.drop_pct > 100) throw new Error('Config drop_pct must be above 0 and at most 100.');
  return cfg;
}

function eventList(config) {
  var seen = {};
  var out = [];
  String(config.key_events).split(/[,\n]/).forEach(function (raw) {
    var name = raw.trim();
    if (name && !seen[name]) {
      seen[name] = true;
      out.push(name);
    }
  });
  return out;
}

function parseDay_(iso) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso).trim());
  if (!m) throw new Error('Not a date in YYYY-MM-DD form: "' + iso + '".');
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function formatDay_(ms) {
  var d = new Date(ms);
  var mm = d.getUTCMonth() + 1;
  var dd = d.getUTCDate();
  return d.getUTCFullYear() + '-' + (mm < 10 ? '0' : '') + mm + '-' + (dd < 10 ? '0' : '') + dd;
}

function addDays_(iso, n) {
  return formatDay_(parseDay_(iso) + n * 86400000);
}

function weekdayOf_(iso) {
  return new Date(parseDay_(iso)).getUTCDay();
}

function windowFor(asOf, config) {
  var recentEnd = addDays_(asOf, -config.latest_day_offset);
  var recentStart = addDays_(recentEnd, -(config.recent_days - 1));
  var baselineEnd = addDays_(recentStart, -1);
  var baselineStart = addDays_(recentStart, -config.baseline_days);
  return {
    baseline_start: baselineStart,
    baseline_end: baselineEnd,
    recent_start: recentStart,
    recent_end: recentEnd
  };
}

function median_(values) {
  if (!values.length) return 0;
  var sorted = values.slice().sort(function (a, b) { return a - b; });
  var mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round(n, places) {
  var f = Math.pow(10, places);
  return Math.round(n * f) / f;
}

function rowsFromTable(table) {
  var headers = (table.headers || []).map(function (h) { return String(h).trim().toLowerCase(); });
  var idx = {};
  INPUT_HEADERS.forEach(function (name) {
    idx[name] = headers.indexOf(name);
    if (idx[name] < 0) {
      throw new Error('Missing the column "' + name + '". Expected headers: ' + INPUT_HEADERS.join(', ') + '.');
    }
  });
  var out = [];
  table.rows.forEach(function (row, i) {
    var rowNumber = i + 2;
    var event = String(row[idx.event_name]).trim();
    var rawDate = String(row[idx.date]).trim();
    if (!event && !rawDate) return;
    if (!event) throw new Error('Row ' + rowNumber + ' has no event_name.');
    var rawCount = String(row[idx.event_count]).replace(/,/g, '').trim();
    var count = Number(rawCount);
    if (rawCount === '' || isNaN(count) || count < 0) {
      throw new Error('Row ' + rowNumber + ' has an event_count that is not a number: "' + row[idx.event_count] + '".');
    }
    parseDay_(rawDate);
    out.push({ date: rawDate, event: event, count: count });
  });
  return out;
}

function checkKeyEvents(rows, supplied, asOfDate) {
  var config = normaliseConfig(supplied);
  var names = eventList(config);
  if (!names.length) throw new Error('List at least one key event name in key_events on the Config tab.');
  if (names.length > config.max_events) {
    throw new Error('key_events lists ' + names.length + ' names; the tested limit is ' + config.max_events + '.');
  }
  var asOf = asOfDate || config.as_of_date;
  if (!asOf) throw new Error('A run date is required.');
  var win = windowFor(asOf, config);

  var byEvent = {};
  rows.forEach(function (r) {
    if (!byEvent[r.event]) byEvent[r.event] = {};
    byEvent[r.event][r.date] = (byEvent[r.event][r.date] || 0) + r.count;
  });

  var recentDays = [];
  for (var i = 0; i < config.recent_days; i++) recentDays.push(addDays_(win.recent_start, i));
  var baselineDays = [];
  for (var b = 0; b < config.baseline_days; b++) baselineDays.push(addDays_(win.baseline_start, b));

  function seriesFor(key) {
    var series = byEvent[key] || {};
    var recent = recentDays.map(function (d) { return series[d] || 0; });
    var refs = recentDays.map(function (d) {
      var wd = weekdayOf_(d);
      var same = baselineDays.filter(function (bd) { return weekdayOf_(bd) === wd; })
        .map(function (bd) { return series[bd] || 0; });
      return median_(same);
    });
    var anyRows = Object.keys(series).some(function (d) { return d >= win.baseline_start && d <= win.recent_end; });
    return { recent: recent, refs: refs, anyRows: anyRows };
  }

  var warnings = [];
  var sess = seriesFor(SESSIONS_KEY);
  var sessionsMissing = !sess.anyRows;
  if (sessionsMissing) {
    warnings.push('No sessions rows (event_name ' + SESSIONS_KEY + ') in the window. Nothing was judged: the data may not have arrived yet, or the table is incomplete.');
  }
  var sessionsRecentSum = sess.recent.reduce(function (a, n) { return a + n; }, 0);
  var sessionsRefSum = sess.refs.reduce(function (a, n) { return a + n; }, 0);
  var sessionsPct = sessionsRefSum > 0 ? round(sessionsRecentSum / sessionsRefSum * 100, 0) : null;
  var sessionsHeld = sessionsPct !== null && sessionsPct >= config.sessions_held_pct;
  var dropFactor = 1 - config.drop_pct / 100;

  var known = {};
  names.forEach(function (n) { known[n] = true; });
  var unlisted = Object.keys(byEvent).filter(function (k) { return k !== SESSIONS_KEY && !known[k]; });
  if (unlisted.length) {
    warnings.push(unlisted.length + ' event name(s) in the table are not listed in key_events and were ignored: ' + unlisted.slice(0, 5).join(', ') + (unlisted.length > 5 ? ', ...' : '') + '.');
  }

  var results = names.map(function (name, order) {
    var s = seriesFor(name);
    var refTotal = s.refs.reduce(function (a, n) { return a + n; }, 0);
    var recentTotal = s.recent.reduce(function (a, n) { return a + n; }, 0);
    var row = {
      event: name,
      order: order,
      status: 'OK',
      recent_counts: s.recent,
      usual_counts: s.refs,
      recent_total: recentTotal,
      usual_total: round(refTotal, 1),
      pct_of_usual: refTotal > 0 ? round(recentTotal / refTotal * 100, 0) : null,
      reading: ''
    };
    if (sessionsMissing) {
      row.status = 'NO_DATA';
      row.reading = 'Not judged: no sessions rows to confirm the data arrived.';
      return row;
    }
    if (!s.anyRows) {
      row.status = 'NOT_SEEN';
      row.reading = 'No rows for this name in the window. Names are case-sensitive; check the spelling, or the event has not fired at all in ' + (config.baseline_days + config.recent_days) + ' days.';
      return row;
    }
    var judged = s.refs.every(function (ref) { return ref >= config.min_baseline_daily; });
    if (!judged) {
      row.status = 'THIN_BASELINE';
      row.reading = 'Not judged: on at least one recent weekday the usual count is under ' + config.min_baseline_daily + ', too few to tell a drop from noise.';
      return row;
    }
    var allZero = s.recent.every(function (n) { return n === 0; });
    var allLow = s.recent.every(function (n, k) { return n <= s.refs[k] * dropFactor; });
    if (allZero) {
      row.status = 'SILENT';
    } else if (allLow) {
      row.status = 'DROP';
    }
    if (row.status === 'SILENT' || row.status === 'DROP') {
      row.reading = sessionsHeld
        ? 'Sessions held (' + sessionsPct + '% of usual) but the event did not. Look at the tag, its trigger, a consent change or a release that touched the page where it fires.'
        : 'Sessions also fell (' + (sessionsPct === null ? 'no usual level' : sessionsPct + '% of usual') + '). Check traffic sources, campaign spend and whether the site or the whole property stopped collecting before blaming this event.';
    } else {
      row.reading = 'Within its usual range for these weekdays.';
    }
    return row;
  });

  results.sort(function (a, b) {
    var d = STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status);
    return d !== 0 ? d : a.order - b.order;
  });

  var counts = {};
  STATUS_ORDER.forEach(function (s) { counts[s] = 0; });
  results.forEach(function (r) { counts[r.status]++; });

  var heartbeat = 'Heartbeat ' + asOf + ': checked ' + names.length + ' key event(s) for ' + recentDays[0] +
    (recentDays.length > 1 ? ' to ' + recentDays[recentDays.length - 1] : '') + ': ' +
    counts.SILENT + ' silent, ' + counts.DROP + ' dropped, ' + counts.NOT_SEEN + ' not seen, ' +
    counts.THIN_BASELINE + ' too thin to judge, ' + counts.NO_DATA + ' without data, ' + counts.OK + ' ok.';

  return {
    summary: {
      run_date: asOf,
      recent_start: win.recent_start,
      recent_end: win.recent_end,
      baseline_start: win.baseline_start,
      baseline_end: win.baseline_end,
      events_checked: names.length,
      counts: counts,
      sessions_pct_of_usual: sessionsPct,
      sessions_held: sessionsMissing ? null : sessionsHeld,
      warnings: warnings,
      heartbeat: heartbeat
    },
    events: results
  };
}

/* ---------------------------------------------------------------- output */

var OUTPUT_HEADERS = ['Status', 'Key event', 'Recent counts', 'Usual for those weekdays', 'Recent as % of usual', 'What it points to'];

function outputRows_(result) {
  return result.events.map(function (e) {
    return [
      e.status,
      e.event,
      e.recent_counts.join(' / '),
      e.usual_counts.join(' / '),
      e.pct_of_usual === null ? '' : e.pct_of_usual,
      e.reading
    ];
  });
}

function writeOutput_(ss, result) {
  var sheet = ss.getSheetByName(TABS.OUTPUT) || ss.insertSheet(TABS.OUTPUT);
  sheet.clear();
  var s = result.summary;
  var block = [
    ['GA4 key event heartbeat', ''],
    ['Heartbeat', s.heartbeat],
    ['Source', s.source || ''],
    ['Run date', s.run_date],
    ['Days checked', s.recent_start + ' to ' + s.recent_end],
    ['Baseline window', s.baseline_start + ' to ' + s.baseline_end],
    ['Sessions vs usual', s.sessions_pct_of_usual === null ? 'not available' : s.sessions_pct_of_usual + '%'],
    ['Warnings', s.warnings.length ? s.warnings.join(' | ') : 'none']
  ];
  sheet.getRange(1, 1, block.length, 2).setValues(block);
  var start = block.length + 2;
  sheet.getRange(start, 1, 1, OUTPUT_HEADERS.length).setValues([OUTPUT_HEADERS]).setFontWeight('bold');
  var rows = outputRows_(result);
  if (rows.length) sheet.getRange(start + 1, 1, rows.length, OUTPUT_HEADERS.length).setValues(rows);
}

function appendLog_(ss, result, scheduled) {
  var sheet = ss.getSheetByName(TABS.LOG) || ss.insertSheet(TABS.LOG);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, 4).setValues([['Run date', 'Trigger', 'Counts', 'Heartbeat']]).setFontWeight('bold');
  }
  var s = result.summary;
  var line = [s.run_date, scheduled ? 'scheduled' : 'manual', JSON.stringify(s.counts), s.heartbeat];
  // Idempotent per run date and trigger: a second run on the same day replaces the line.
  var last = sheet.getLastRow();
  for (var r = 2; r <= last; r++) {
    var existing = sheet.getRange(r, 1, 1, 2).getValues()[0];
    var existingDate = existing[0] instanceof Date ? Utilities.formatDate(existing[0], 'UTC', 'yyyy-MM-dd') : String(existing[0]);
    if (existingDate === s.run_date && existing[1] === line[1]) {
      sheet.getRange(r, 1, 1, 4).setValues([line]);
      return;
    }
  }
  sheet.appendRow(line);
}

function subjectFor_(result) {
  var c = result.summary.counts;
  var bad = c.SILENT + c.DROP;
  return 'GA4 key events ' + result.summary.run_date + ': ' + (bad ? bad + ' need attention' : 'heartbeat, nothing flagged');
}

function renderTextSummary_(result) {
  var lines = [result.summary.heartbeat, ''];
  result.events.forEach(function (e) {
    lines.push(e.status + '  ' + e.event + '  recent ' + e.recent_counts.join('/') + ' vs usual ' + e.usual_counts.join('/'));
    if (e.status !== 'OK') lines.push('    ' + e.reading);
  });
  result.summary.warnings.forEach(function (w) { lines.push('Warning: ' + w); });
  return lines.join('\n');
}

/* --------------------------------------------------------------- trigger */

function installDailyTrigger() {
  removeDailyTrigger();
  var config = readConfig_(SpreadsheetApp.getActive());
  ScriptApp.newTrigger(TRIGGER_HANDLER).timeBased().everyDays(1).atHour(config.trigger_hour).create();
}

function removeDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === TRIGGER_HANDLER) ScriptApp.deleteTrigger(t);
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    normaliseConfig: normaliseConfig,
    eventList: eventList,
    windowFor: windowFor,
    rowsFromTable: rowsFromTable,
    checkKeyEvents: checkKeyEvents,
    outputRows_: outputRows_,
    renderTextSummary_: renderTextSummary_,
    OUTPUT_HEADERS: OUTPUT_HEADERS,
    SESSIONS_KEY: SESSIONS_KEY
  };
}
