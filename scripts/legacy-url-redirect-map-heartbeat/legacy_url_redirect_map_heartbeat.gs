/**
 * Legacy URL redirect map heartbeat  v0.1.0
 * https://github.com/amit-labs/ockhira-automation-lab
 *
 * Reads a redirect map you keep on the Map tab (old URL, expected target,
 * optional priority), fetches each old URL without following redirects,
 * walks the chain hop by hop, and reports every old URL that no longer lands
 * where the map says it should: lost redirect (404/410), old page served
 * again (200), wrong destination, broken destination, loop, chain, or a
 * temporary redirect where a permanent one was meant.
 *
 * Reads public URLs and writes to this spreadsheet only. It never edits the
 * site, the server's redirect rules or Search Console. Email goes only to the
 * Config recipient.
 *
 * Pure engine functions (no Apps Script services) sit in the middle section
 * so they can be tested under Node; see tests/run_fixture_test.js.
 */

var TABS = {
  CONFIG: 'Config',
  MAP: 'Map',
  OUTPUT: 'Output',
  HISTORY: 'History'
};

var VERSION = 'v0.1.0';

var CONFIG_DEFAULTS = {
  max_rows_per_run: 300,
  fetch_batch_size: 20,
  max_hops: 10,
  ignore_trailing_slash: 'no',
  email_recipient: '',
  email_only_when_issues: 'no'
};

var SEVERITY = {
  redirect_lost: 1,
  old_page_served: 2,
  wrong_target: 3,
  target_broken: 4,
  loop: 5,
  too_many_hops: 6,
  server_error: 7,
  fetch_error: 8,
  temporary_redirect: 9,
  chain: 10,
  map_error: 11
};

var NEXT_STEP = {
  redirect_lost: 'The old URL now returns 404/410. Restore the redirect rule; a deploy, plugin update or rules-file overwrite usually removed it.',
  old_page_served: 'The old URL answers 200 itself instead of redirecting. Check whether the old page was restored or the rule was dropped; put the 301 back.',
  wrong_target: 'The chain lands somewhere other than the mapped target. Point the rule at the mapped target, or update the map if the target moved on purpose.',
  target_broken: 'The redirect fires but the page it lands on does not return 200. Fix the destination page, or repoint the redirect.',
  loop: 'The chain comes back to a URL it already visited. Find the two rules that point at each other and remove one.',
  too_many_hops: 'The chain did not finish within the hop limit. Collapse it so the old URL points straight at the final target.',
  server_error: 'Re-check by hand. If it repeats on the next run, raise it with whoever runs the server.',
  fetch_error: 'The request failed before a status came back. Re-check by hand; repeated failures usually mean a firewall or bot block.',
  temporary_redirect: 'A hop uses 302 or 307. If the move is permanent, change it to 301 or 308.',
  chain: 'The old URL reaches the right target through more than one hop. Point the first rule straight at the final target.',
  map_error: 'Fix this row on the Map tab.'
};

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Redirect map heartbeat')
    .addItem('Check the redirect map now', 'runHeartbeat')
    .addItem('Install the daily trigger', 'installDailyTrigger')
    .addItem('Remove the daily trigger', 'removeTriggers')
    .addToUi();
}

function installDailyTrigger() {
  removeTriggers();
  ScriptApp.newTrigger('runHeartbeat').timeBased().everyDays(1).atHour(6).create();
}

function removeTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runHeartbeat') {
      ScriptApp.deleteTrigger(t);
    }
  });
}

/* ----------------------------------------------------------- Apps Script */

function runHeartbeat() {
  var ss = SpreadsheetApp.getActive();
  var config = readConfig_(ss);
  var rows = readMap_(ss);
  var props = PropertiesService.getDocumentProperties();
  var cursor = Number(props.getProperty('cursor') || 0);
  var win = pickWindow(rows.length, cursor, config.max_rows_per_run);

  var chains = {};
  var urls = [];
  win.indexes.forEach(function (i) {
    var u = String(rows[i].old_url || '').trim();
    if (/^https?:\/\//i.test(u) && urls.indexOf(u) < 0) {
      urls.push(u);
    }
  });
  for (var b = 0; b < urls.length; b += config.fetch_batch_size) {
    var batch = urls.slice(b, b + config.fetch_batch_size);
    var first;
    try {
      first = UrlFetchApp.fetchAll(batch.map(function (u) { return requestFor_(u); }));
    } catch (e) {
      first = null;
    }
    batch.forEach(function (u, k) {
      var r0 = first ? hopFrom_(first[k]) : fetchHop_(u);
      chains[u] = walkChain(u, r0, config.max_hops, fetchHop_);
    });
  }

  var previous = [];
  try {
    previous = JSON.parse(props.getProperty('previous_keys') || '[]');
  } catch (e) {
    previous = [];
  }

  var result = checkRedirectMap({
    rows: rows,
    window: win,
    chains: chains,
    previous_keys: previous,
    now_iso: new Date().toISOString()
  }, config);

  props.setProperty('cursor', String(win.next_cursor));
  var keys = JSON.stringify(result.current_keys);
  if (keys.length < 8500) {
    props.setProperty('previous_keys', keys);
  } else {
    props.deleteProperty('previous_keys');
  }
  writeOutput_(ss, result);
  appendHistory_(ss, result);

  var send = config.email_recipient &&
    !(config.email_only_when_issues === 'yes' && result.summary.issues === 0);
  if (send) {
    MailApp.sendEmail(config.email_recipient, subjectLine(result), renderTextSummary(result));
  }
}

function requestFor_(url) {
  return { url: url, method: 'get', followRedirects: false, muteHttpExceptions: true };
}

function hopFrom_(r) {
  var headers = r.getAllHeaders();
  var location = '';
  Object.keys(headers).forEach(function (k) {
    if (k.toLowerCase() === 'location') {
      location = String(headers[k]);
    }
  });
  return { status: r.getResponseCode(), location: location };
}

function fetchHop_(url) {
  try {
    return hopFrom_(UrlFetchApp.fetch(url, requestFor_(url)));
  } catch (e) {
    return { status: 0, location: '', error: String(e).slice(0, 200) };
  }
}

/**
 * Walks a redirect chain one request per hop. Stops at a non-3xx, a repeat
 * URL (recorded as status -1, a loop) or the hop limit. fetchFn(url) returns
 * { status, location, error }; Apps Script passes fetchHop_, tests pass a stub.
 */
function walkChain(url, firstHop, maxHops, fetchFn) {
  var hops = [{ url: url, status: firstHop.status, location: firstHop.location, error: firstHop.error }];
  var seen = {};
  seen[normaliseUrl(url, false)] = true;
  var current = hops[0];
  while (isRedirect(current.status) && current.location && hops.length <= maxHops) {
    var next = resolveUrl(current.location, current.url);
    if (seen[normaliseUrl(next, false)]) {
      hops.push({ url: next, status: -1, location: '' });
      break;
    }
    seen[normaliseUrl(next, false)] = true;
    var h = fetchFn(next);
    current = { url: next, status: h.status, location: h.location, error: h.error };
    hops.push(current);
  }
  return hops;
}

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

function readMap_(ss) {
  var sheet = ss.getSheetByName(TABS.MAP);
  if (!sheet) {
    throw new Error('Missing the ' + TABS.MAP + ' tab.');
  }
  return parseMapRows(sheet.getDataRange().getValues());
}

/* ----------------------------------------------------------- pure engine */

function normaliseConfig(supplied) {
  var c = {};
  Object.keys(CONFIG_DEFAULTS).forEach(function (k) {
    var v = supplied && supplied[k] !== undefined && supplied[k] !== '' ? supplied[k] : CONFIG_DEFAULTS[k];
    c[k] = typeof CONFIG_DEFAULTS[k] === 'number' ? Number(v) : String(v).trim().toLowerCase();
    if (typeof CONFIG_DEFAULTS[k] === 'number' && !(c[k] > 0)) {
      throw new Error('Config ' + k + ' must be a positive number, got: ' + v);
    }
  });
  if (c.max_hops > 20) {
    throw new Error('Config max_hops is capped at 20 to bound requests per row.');
  }
  c.email_recipient = String((supplied && supplied.email_recipient) || '').trim();
  return c;
}

/**
 * Map rows: header row first. Columns are found by header name
 * (old_url, expected_target, priority, note), case-insensitive, in any order.
 */
function parseMapRows(values) {
  if (!values.length) {
    throw new Error('The Map tab is empty. Add a header row: old_url, expected_target, priority, note.');
  }
  var header = values[0].map(function (h) { return String(h).trim().toLowerCase(); });
  var col = {
    old_url: header.indexOf('old_url'),
    expected_target: header.indexOf('expected_target'),
    priority: header.indexOf('priority'),
    note: header.indexOf('note')
  };
  if (col.old_url < 0 || col.expected_target < 0) {
    throw new Error('The Map tab needs old_url and expected_target columns in its header row.');
  }
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var v = values[i];
    var oldUrl = String(v[col.old_url] || '').trim();
    var target = String(v[col.expected_target] || '').trim();
    if (!oldUrl && !target) {
      continue;
    }
    var p = col.priority >= 0 ? Number(v[col.priority]) : NaN;
    rows.push({
      row: i + 1,
      old_url: oldUrl,
      expected_target: target,
      priority: isFinite(p) ? p : 0,
      note: col.note >= 0 ? String(v[col.note] || '').trim() : ''
    });
  }
  return rows;
}

function isRedirect(status) {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function resolveUrl(href, base) {
  href = String(href).trim();
  if (/^https?:\/\//i.test(href)) {
    return href;
  }
  var origin = base.match(/^(https?:\/\/[^\/?#]+)/i)[1];
  if (href.indexOf('//') === 0) {
    return base.split(':')[0] + ':' + href;
  }
  if (href.charAt(0) === '/') {
    return origin + href;
  }
  var dir = base.replace(/[?#].*$/, '').replace(/[^\/]*$/, '');
  return dir + href;
}

/** Lower-cases scheme and host, drops default ports and fragments; optionally ignores one trailing slash on the path. */
function normaliseUrl(u, ignoreTrailingSlash) {
  var m = String(u).trim().match(/^(https?):\/\/([^\/?#]+)([^?#]*)(\?[^#]*)?/i);
  if (!m) {
    return String(u).trim();
  }
  var scheme = m[1].toLowerCase();
  var host = m[2].toLowerCase().replace(scheme === 'https' ? /:443$/ : /:80$/, '');
  var path = m[3] || '/';
  if (ignoreTrailingSlash && path.length > 1) {
    path = path.replace(/\/$/, '');
  }
  return scheme + '://' + host + path + (m[4] || '');
}

function pickWindow(total, cursor, size) {
  var start = total ? cursor % total : 0;
  var n = Math.min(size, total);
  var indexes = [];
  for (var i = 0; i < n; i++) {
    indexes.push((start + i) % total);
  }
  return { indexes: indexes, start: start, checked: n, total: total,
    next_cursor: total ? (start + n) % total : 0, full_coverage: n === total };
}

function describeChain(hops) {
  return hops.map(function (h) {
    return (h.status === -1 ? 'LOOP' : h.status === 0 ? 'no response' : h.status) + ' ' + h.url;
  }).join(' > ');
}

function finding(row, type, detail, hops) {
  return {
    row: row.row,
    old_url: row.old_url,
    expected_target: row.expected_target,
    priority: row.priority,
    issue: type,
    severity: SEVERITY[type],
    detail: detail,
    chain: hops ? describeChain(hops) : '',
    note: row.note,
    next_step: NEXT_STEP[type]
  };
}

/**
 * Classifies one map row against its walked chain. A row can carry a primary
 * finding (where it lands) plus temporary_redirect and chain as secondary ones.
 */
function classifyRow(row, hops, config) {
  var slash = config.ignore_trailing_slash === 'yes';
  var expected = normaliseUrl(resolveUrl(row.expected_target, row.old_url), slash);
  var out = [];
  if (!hops || !hops.length) {
    return [finding(row, 'fetch_error', 'not fetched', null)];
  }
  var first = hops[0];
  var last = hops[hops.length - 1];
  var redirectHops = hops.filter(function (h) { return isRedirect(h.status); });

  if (first.status === 0) {
    return [finding(row, 'fetch_error', first.error || 'no response', hops)];
  }
  if (first.status === 404 || first.status === 410) {
    return [finding(row, 'redirect_lost', 'old URL returns ' + first.status, hops)];
  }
  if (first.status >= 500) {
    return [finding(row, 'server_error', 'old URL returns ' + first.status, hops)];
  }
  if (first.status === 200) {
    if (normaliseUrl(row.old_url, slash) === expected) {
      return [];
    }
    return [finding(row, 'old_page_served', 'old URL returns 200 with no redirect', hops)];
  }
  if (!isRedirect(first.status)) {
    return [finding(row, 'server_error', 'old URL returns ' + first.status + ' (neither a redirect nor 200)', hops)];
  }
  if (isRedirect(first.status) && !first.location) {
    return [finding(row, 'target_broken', first.status + ' with no Location header', hops)];
  }

  if (last.status === -1) {
    out.push(finding(row, 'loop', 'chain returns to ' + last.url, hops));
  } else if (isRedirect(last.status)) {
    out.push(finding(row, 'too_many_hops', 'still redirecting after ' + (hops.length - 1) + ' hop(s)', hops));
  } else if (last.status === 0) {
    out.push(finding(row, 'fetch_error', 'no response at ' + last.url, hops));
  } else {
    var landed = normaliseUrl(last.url, slash);
    if (landed !== expected) {
      out.push(finding(row, 'wrong_target', 'lands on ' + last.url + ' (' + last.status + '), map says ' +
        resolveUrl(row.expected_target, row.old_url), hops));
    } else if (last.status !== 200) {
      out.push(finding(row, 'target_broken', 'mapped target returns ' + last.status, hops));
    }
  }

  var temporary = redirectHops.filter(function (h) { return h.status === 302 || h.status === 303 || h.status === 307; });
  if (temporary.length) {
    out.push(finding(row, 'temporary_redirect', temporary.map(function (h) { return h.status + ' at ' + h.url; }).join('; '), hops));
  }
  var primaryProblem = out.some(function (x) { return x.issue !== 'temporary_redirect'; });
  if (!primaryProblem && redirectHops.length > 1) {
    out.push(finding(row, 'chain', redirectHops.length + ' hops to the mapped target', hops));
  }
  return out;
}

function validateRows(rows) {
  var errors = [];
  var seen = {};
  var oldSet = {};
  rows.forEach(function (r) {
    var k = normaliseUrl(r.old_url, false);
    if (/^https?:\/\//i.test(r.old_url) && !oldSet[k]) {
      oldSet[k] = r.row;
    }
  });
  var bad = {};
  rows.forEach(function (r) {
    if (!/^https?:\/\//i.test(r.old_url)) {
      errors.push(finding(r, 'map_error', 'old_url must be a full http(s) URL', null));
      bad[r.row] = true;
      return;
    }
    if (!r.expected_target) {
      errors.push(finding(r, 'map_error', 'expected_target is empty', null));
      bad[r.row] = true;
      return;
    }
    var key = normaliseUrl(r.old_url, false);
    if (seen[key]) {
      errors.push(finding(r, 'map_error', 'old_url already mapped on row ' + seen[key] + '; this row is skipped', null));
      bad[r.row] = true;
      return;
    }
    seen[key] = r.row;
    var target = normaliseUrl(resolveUrl(r.expected_target, r.old_url), false);
    if (oldSet[target] && target !== key) {
      errors.push(finding(r, 'map_error', 'expected_target is itself an old URL on row ' + oldSet[target] +
        '; map straight to that row\'s target so the chain is one hop', null));
    }
  });
  return { errors: errors, bad: bad };
}

/**
 * input: { rows[], window, chains{old_url: hops[]}, previous_keys[], now_iso }
 * Returns a deterministic report: summary plus findings sorted by severity,
 * then priority (high first), then old URL.
 */
function checkRedirectMap(input, config) {
  var v = validateRows(input.rows);
  var findings = v.errors.slice();
  var ok = 0;
  input.window.indexes.forEach(function (i) {
    var r = input.rows[i];
    if (v.bad[r.row]) {
      return;
    }
    var f = classifyRow(r, input.chains[r.old_url], config);
    if (!f.length) {
      ok++;
    }
    findings = findings.concat(f);
  });
  var prev = {};
  (input.previous_keys || []).forEach(function (k) { prev[k] = true; });
  var hasPrevious = !!(input.previous_keys && input.previous_keys.length);
  findings.forEach(function (x) {
    x.key = x.issue + '|' + normaliseUrl(x.old_url, false);
    x.is_new = hasPrevious && x.issue !== 'map_error' ? !prev[x.key] : false;
  });
  findings.sort(function (a, b) {
    return a.severity - b.severity || b.priority - a.priority ||
      (a.old_url < b.old_url ? -1 : a.old_url > b.old_url ? 1 : 0);
  });

  var warnings = [];
  if (!input.window.full_coverage) {
    warnings.push('Checked ' + input.window.checked + ' of ' + input.window.total + ' map rows, starting at #' +
      (input.window.start + 1) + '. The next run continues from #' + (input.window.next_cursor + 1) + '.');
  }
  if (!hasPrevious) {
    warnings.push('No previous run stored, so nothing is marked new this time.');
  }
  var fetchFails = findings.filter(function (x) { return x.issue === 'fetch_error'; }).length;
  if (input.window.checked >= 5 && fetchFails >= input.window.checked * 0.5) {
    warnings.push('Half or more of the checked rows got no response. That usually means a firewall is blocking the checker, not that the redirects are broken.');
  }

  var byIssue = {};
  var rowsWithIssue = {};
  var newCount = 0;
  findings.forEach(function (x) {
    byIssue[x.issue] = (byIssue[x.issue] || 0) + 1;
    rowsWithIssue[x.row] = true;
    if (x.is_new) {
      newCount++;
    }
  });
  var currentKeys = findings.filter(function (x) { return x.issue !== 'map_error'; })
    .map(function (x) { return x.key; }).sort();
  return {
    summary: {
      version: VERSION,
      run_at: input.now_iso,
      map_rows: input.rows.length,
      rows_checked: input.window.checked,
      rows_ok: ok,
      rows_with_issues: Object.keys(rowsWithIssue).length,
      issues: findings.length,
      new_issues: newCount,
      by_issue: byIssue,
      warnings: warnings
    },
    issues: findings,
    current_keys: currentKeys
  };
}

function countText(obj) {
  return Object.keys(obj).sort(function (a, b) { return SEVERITY[a] - SEVERITY[b]; })
    .map(function (k) { return k + ': ' + obj[k]; }).join(', ') || 'none';
}

function subjectLine(result) {
  var s = result.summary;
  if (!s.issues) {
    return 'Redirect map heartbeat: all ' + s.rows_checked + ' checked redirects land where mapped';
  }
  return 'Redirect map heartbeat: ' + s.rows_with_issues + ' row(s) with issues' +
    (s.new_issues ? ', ' + s.new_issues + ' new since last run' : '') +
    ' (' + s.rows_checked + ' of ' + s.map_rows + ' checked)';
}

function renderTextSummary(result) {
  var s = result.summary;
  var lines = [
    'Legacy URL redirect map heartbeat ' + s.version,
    'Run at: ' + s.run_at,
    'Rows checked: ' + s.rows_checked + ' of ' + s.map_rows + ' (' + s.rows_ok + ' clean)',
    'Issues: ' + s.issues + ' on ' + s.rows_with_issues + ' row(s), ' + s.new_issues + ' new (' + countText(s.by_issue) + ')'
  ];
  s.warnings.forEach(function (w) { lines.push('Warning: ' + w); });
  lines.push('');
  if (!s.issues) {
    lines.push('Every checked old URL lands on its mapped target in one permanent hop. This email is the heartbeat: if it stops arriving, the check has stopped running.');
  }
  result.issues.slice(0, 30).forEach(function (x) {
    lines.push((x.is_new ? 'NEW ' : '') + '[' + x.issue + '] ' + x.old_url + ' - ' + x.detail);
  });
  if (result.issues.length > 30) {
    lines.push('... and ' + (result.issues.length - 30) + ' more in the Output tab.');
  }
  return lines.join('\n');
}

/* --------------------------------------------------------------- writing */

var OUTPUT_HEADERS = ['Severity', 'Issue', 'New', 'Map row', 'Priority', 'Old URL', 'Expected target', 'Detail', 'Chain', 'Note', 'Next step'];

function writeOutput_(ss, result) {
  var sheet = ss.getSheetByName(TABS.OUTPUT) || ss.insertSheet(TABS.OUTPUT);
  sheet.clear();
  var s = result.summary;
  var header = [
    ['Legacy URL redirect map heartbeat', s.version],
    ['Run at', s.run_at],
    ['Rows checked / in map', s.rows_checked + ' / ' + s.map_rows],
    ['Clean rows', s.rows_ok],
    ['Issues (rows affected, new)', s.issues + ' (' + s.rows_with_issues + ', ' + s.new_issues + ' new)'],
    ['By issue', countText(s.by_issue)],
    ['Warnings', s.warnings.join(' | ') || 'none'],
    ['', '']
  ];
  sheet.getRange(1, 1, header.length, 2).setValues(header);
  var startRow = header.length + 1;
  sheet.getRange(startRow, 1, 1, OUTPUT_HEADERS.length).setValues([OUTPUT_HEADERS]);
  if (!result.issues.length) {
    sheet.getRange(startRow + 1, 1, 1, 2).setValues([['', 'No issues. ' + s.rows_checked + ' rows checked.']]);
    return;
  }
  var body = result.issues.map(function (x) {
    return [x.severity, x.issue, x.is_new ? 'yes' : '', x.row, x.priority, x.old_url, x.expected_target,
      x.detail, x.chain, x.note, x.next_step];
  });
  sheet.getRange(startRow + 1, 1, body.length, OUTPUT_HEADERS.length).setValues(body);
}

function appendHistory_(ss, result) {
  var sheet = ss.getSheetByName(TABS.HISTORY) || ss.insertSheet(TABS.HISTORY);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['Run at', 'Map rows', 'Rows checked', 'Clean rows', 'Rows with issues', 'Issues', 'New', 'By issue', 'Warnings']);
  }
  var s = result.summary;
  sheet.appendRow([s.run_at, s.map_rows, s.rows_checked, s.rows_ok, s.rows_with_issues, s.issues, s.new_issues,
    countText(s.by_issue), s.warnings.length]);
}

if (typeof module !== 'undefined') {
  module.exports = {
    normaliseConfig: normaliseConfig,
    parseMapRows: parseMapRows,
    resolveUrl: resolveUrl,
    normaliseUrl: normaliseUrl,
    pickWindow: pickWindow,
    classifyRow: classifyRow,
    walkChain: walkChain,
    checkRedirectMap: checkRedirectMap,
    renderTextSummary: renderTextSummary,
    subjectLine: subjectLine,
    CONFIG_DEFAULTS: CONFIG_DEFAULTS
  };
}
