/**
 * robots.txt crawl access watch  v0.1.0
 * https://github.com/amit-labs/ockhira-automation-lab
 *
 * Fetches the live robots.txt for every host on the Watch tab, works out
 * whether each crawler you care about may fetch each URL you listed, and
 * compares both the answer and the file with the baseline you last accepted.
 *
 * Reads public files and writes to this spreadsheet only. It never edits
 * robots.txt, the site, a CDN or Search Console. Email goes only to the
 * Config recipient.
 *
 * Pure engine functions (no Apps Script services) sit in the middle section
 * so they can be tested under Node; see tests/run_fixture_test.js.
 */

var VERSION = 'v0.1.0';

var TABS = {
  CONFIG: 'Config',
  WATCH: 'Watch',
  BASELINE: 'Baseline',
  OUTPUT: 'Output',
  HISTORY: 'History'
};

var CONFIG_DEFAULTS = {
  crawlers: 'Googlebot, Bingbot, OAI-SearchBot',
  check_every_hours: 6,
  email_recipient: ''
};

/** Google reads the first 500 KiB of the file and ignores the rest. */
var MAX_BYTES = 500 * 1024;
/** Google follows at least five redirect hops on robots.txt, then treats it as a 404. */
var MAX_REDIRECTS = 5;
var MAX_HOSTS = 20;
var MAX_WATCH_ROWS = 500;
var PROBE_PATH = '/crawl-access-watch-probe';

/** Google crawlers that answer to a second token when their own is not named. */
var FALLBACK_TOKENS = {
  'googlebot-image': ['googlebot'],
  'googlebot-news': ['googlebot'],
  'googlebot-video': ['googlebot']
};
/** Crawlers documented as ignoring the * group: they obey only a group that names them. */
var IGNORES_STAR = { 'adsbot-google': true, 'adsbot-google-mobile': true };

/** Misspellings Google's open-source parser accepts as the real directive. */
var KEY_ALIASES = {
  'useragent': 'user-agent', 'user agent': 'user-agent',
  'dissallow': 'disallow', 'dissalow': 'disallow', 'disalow': 'disallow',
  'diasllow': 'disallow', 'disallaw': 'disallow'
};

var SEVERITY = {
  site_blocked: 1,
  url_blocked: 2,
  file_unreachable: 3,
  not_a_robots_file: 4,
  file_missing: 5,
  block_lifted: 6,
  file_too_large: 7,
  rules_changed: 8,
  watch_error: 9
};

var NEXT_STEP = {
  site_blocked: 'Restore the last good file from the Baseline tab, then use Request a recrawl in the Search Console robots.txt report.',
  url_blocked: 'Read the deciding rule. If the block is deliberate, set expected to "block" on the Watch tab; if not, remove or narrow the rule.',
  file_unreachable: 'Open the robots.txt address in a browser, then check firewall, rate-limit and CDN rules. Google can pause crawling while the file answers 429 or 5xx.',
  not_a_robots_file: 'The address returns something with no robots.txt rules in it, usually an HTML page. Serve the plain-text file again.',
  file_missing: 'The file used to exist and now returns 4xx, which Google reads as no restrictions. Restore it if you rely on any Disallow rule.',
  block_lifted: 'A URL you want blocked is crawlable. Check whether a group naming this crawler replaced the * rules, or the rule was removed.',
  file_too_large: 'Google ignores everything past 500 KiB. Shorten the file.',
  rules_changed: 'Read the changed lines. If the edit was intended, choose "Accept the current files as the baseline".',
  watch_error: 'Fix this row on the Watch tab.'
};

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('robots.txt watch')
    .addItem('Check crawl access now', 'runWatch')
    .addItem('Accept the current files as the baseline', 'acceptBaseline')
    .addItem('Install the trigger', 'installTrigger')
    .addItem('Remove the trigger', 'removeTriggers')
    .addToUi();
}

function installTrigger() {
  removeTriggers();
  var hours = readConfig_(SpreadsheetApp.getActive()).check_every_hours;
  var t = ScriptApp.newTrigger('runWatch').timeBased();
  if (hours === 24) {
    t.everyDays(1).atHour(6).create();
  } else {
    t.everyHours(hours).create();
  }
}

function removeTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runWatch') {
      ScriptApp.deleteTrigger(t);
    }
  });
}

/* ----------------------------------------------------------- Apps Script */

function runWatch() {
  var ss = SpreadsheetApp.getActive();
  var config = readConfig_(ss);
  var watch = parseWatchRows(readTab_(ss, TABS.WATCH));
  var files = fetchFiles_(watch);
  var baseline = parseBaselineRows(readTab_(ss, TABS.BASELINE, true));
  var props = PropertiesService.getDocumentProperties();
  var previous = null;
  try {
    previous = JSON.parse(props.getProperty('previous_keys') || 'null');
  } catch (e) {
    previous = null;
  }

  var result = checkAccess({
    watch: watch,
    files: files,
    baseline: baseline,
    previous_keys: previous,
    now_iso: new Date().toISOString()
  }, config);

  if (result.new_baseline_hosts.length) {
    writeBaseline_(ss, mergeBaseline(baseline, files, result.new_baseline_hosts));
  }
  writeOutput_(ss, result);
  appendHistory_(ss, result);

  var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  if (config.email_recipient && shouldEmail(result, props.getProperty('last_email_day'), today)) {
    MailApp.sendEmail(config.email_recipient, subjectLine(result), renderTextSummary(result));
    props.setProperty('last_email_day', today);
  }
  // Saved after the email, so a failed send is retried as new on the next run.
  var keys = JSON.stringify(result.current_keys);
  if (keys.length < 8500) {
    props.setProperty('previous_keys', keys);
  } else {
    props.deleteProperty('previous_keys');
  }
}

/** Operator action: the files as they are right now become the new baseline. */
function acceptBaseline() {
  var ss = SpreadsheetApp.getActive();
  var watch = parseWatchRows(readTab_(ss, TABS.WATCH));
  var files = fetchFiles_(watch);
  var baseline = parseBaselineRows(readTab_(ss, TABS.BASELINE, true));
  var good = Object.keys(files).filter(function (h) { return isUsable(files[h]); });
  writeBaseline_(ss, mergeBaseline(baseline, files, good));
  var skipped = Object.keys(files).length - good.length;
  SpreadsheetApp.getUi().alert('Baseline saved for ' + good.length + ' host(s).' +
    (skipped ? ' ' + skipped + ' host(s) did not return a usable robots.txt and keep their old baseline.' : ''));
}

function fetchFiles_(watch) {
  var files = {};
  hostsOf(watch).forEach(function (origin) {
    var f = fetchRobots(origin + '/robots.txt', fetchOnce_);
    if (f.status === 0 || f.status === 429 || f.status >= 500) {
      Utilities.sleep(3000);
      f = fetchRobots(origin + '/robots.txt', fetchOnce_);
    }
    files[origin] = f;
  });
  return files;
}

function fetchOnce_(url) {
  try {
    var r = UrlFetchApp.fetch(url, { followRedirects: false, muteHttpExceptions: true });
    var headers = r.getAllHeaders();
    var location = '';
    Object.keys(headers).forEach(function (k) {
      if (k.toLowerCase() === 'location') {
        location = String(headers[k]);
      }
    });
    return { status: r.getResponseCode(), location: location, body: r.getContentText('UTF-8') };
  } catch (e) {
    return { status: 0, location: '', body: '', error: String(e).slice(0, 200) };
  }
}

function readConfig_(ss) {
  var values = readTab_(ss, TABS.CONFIG);
  var supplied = {};
  for (var i = 1; i < values.length; i++) {
    var key = String(values[i][0]).trim();
    if (key) {
      supplied[key] = values[i][1];
    }
  }
  return normaliseConfig(supplied);
}

function readTab_(ss, name, optional) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    if (optional) {
      return [];
    }
    throw new Error('Missing the ' + name + ' tab.');
  }
  return sheet.getLastRow() ? sheet.getDataRange().getValues() : [];
}

/* ----------------------------------------------------------- pure engine */

function normaliseConfig(supplied) {
  supplied = supplied || {};
  var raw = String(supplied.crawlers || CONFIG_DEFAULTS.crawlers);
  var crawlers = raw.split(',').map(function (s) { return s.trim(); }).filter(String);
  crawlers.forEach(function (c) {
    if (!/^[a-z_-]+$/i.test(c)) {
      throw new Error('Config crawlers: "' + c + '" is not a robots.txt product token. Use names such as Googlebot or OAI-SearchBot.');
    }
  });
  if (!crawlers.length || crawlers.length > 12) {
    throw new Error('Config crawlers needs between 1 and 12 names, separated by commas.');
  }
  var hours = Number(supplied.check_every_hours || CONFIG_DEFAULTS.check_every_hours);
  if ([1, 2, 4, 6, 8, 12, 24].indexOf(hours) < 0) {
    throw new Error('Config check_every_hours must be 1, 2, 4, 6, 8, 12 or 24.');
  }
  return {
    crawlers: crawlers,
    check_every_hours: hours,
    email_recipient: String(supplied.email_recipient || '').trim()
  };
}

/** Watch rows: header row first, columns found by name: url, expected (allow or block), note. */
function parseWatchRows(values) {
  if (!values.length) {
    throw new Error('The Watch tab is empty. Add a header row: url, expected, note.');
  }
  var header = values[0].map(function (h) { return String(h).trim().toLowerCase(); });
  var cu = header.indexOf('url');
  var ce = header.indexOf('expected');
  var cn = header.indexOf('note');
  if (cu < 0) {
    throw new Error('The Watch tab needs a url column in its header row.');
  }
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var url = String(values[i][cu] || '').trim();
    if (!url) {
      continue;
    }
    var expected = ce >= 0 ? String(values[i][ce] || '').trim().toLowerCase() : '';
    var row = { row: i + 1, url: url, expected: expected || 'allow', note: cn >= 0 ? String(values[i][cn] || '').trim() : '' };
    var parts = splitUrl(url);
    if (!parts) {
      row.error = 'url must be a full http(s) address';
    } else if (row.expected !== 'allow' && row.expected !== 'block') {
      row.error = 'expected must be allow or block, got "' + expected + '"';
    } else {
      row.origin = parts.origin;
      row.path = parts.path;
    }
    rows.push(row);
  }
  if (!rows.length) {
    throw new Error('The Watch tab has no URLs. List the pages that must stay crawlable.');
  }
  if (rows.length > MAX_WATCH_ROWS) {
    throw new Error('The Watch tab is capped at ' + MAX_WATCH_ROWS + ' URLs. One or two per template is enough.');
  }
  if (hostsOf(rows).length > MAX_HOSTS) {
    throw new Error('The Watch tab covers more than ' + MAX_HOSTS + ' hosts. Split it across two sheets.');
  }
  return rows;
}

function splitUrl(url) {
  var m = String(url).trim().match(/^(https?):\/\/([^\/?#\s]+)([^?#]*)(\?[^#]*)?/i);
  if (!m) {
    return null;
  }
  var scheme = m[1].toLowerCase();
  var host = m[2].toLowerCase().replace(scheme === 'https' ? /:443$/ : /:80$/, '');
  return { origin: scheme + '://' + host, path: (m[3] || '/') + (m[4] || '') };
}

function hostsOf(watch) {
  var hosts = [];
  watch.forEach(function (r) {
    if (r.origin && hosts.indexOf(r.origin) < 0) {
      hosts.push(r.origin);
    }
  });
  return hosts;
}

/** Follows redirects on robots.txt itself. fetchFn(url) returns { status, location, body, error }. */
function fetchRobots(url, fetchFn) {
  var current = url;
  for (var hop = 0; hop <= MAX_REDIRECTS; hop++) {
    var r = fetchFn(current);
    if (r.status >= 300 && r.status < 400 && r.location) {
      current = resolveUrl(r.location, current);
      continue;
    }
    return { status: r.status, body: r.body || '', error: r.error || '', final_url: current };
  }
  return { status: 404, body: '', error: 'more than ' + MAX_REDIRECTS + ' redirects', final_url: current };
}

function resolveUrl(href, base) {
  href = String(href).trim();
  if (/^https?:\/\//i.test(href)) {
    return href;
  }
  if (href.indexOf('//') === 0) {
    return base.split(':')[0] + ':' + href;
  }
  var origin = base.match(/^(https?:\/\/[^\/?#]+)/i)[1];
  if (href.charAt(0) === '/') {
    return origin + href;
  }
  return base.replace(/[?#].*$/, '').replace(/[^\/]*$/, '') + href;
}

function byteLength(s) {
  return unescape(encodeURIComponent(s)).length;
}

function truncateBytes(s, max) {
  if (s.length * 3 <= max || byteLength(s) <= max) {
    return s;
  }
  var bytes = unescape(encodeURIComponent(s)).slice(0, max);
  return decodeURIComponent(escape(bytes.replace(/[\xC0-\xFF][\x80-\xBF]*$/, '')));
}

/**
 * Parses robots.txt into groups. Only user-agent, allow and disallow shape a
 * group: a sitemap, crawl-delay, unknown or blank line between two user-agent
 * lines does not separate them, so both share the rules that follow.
 */
function parseRobots(text) {
  var groups = [];
  var current = null;
  var sawRule = true;
  var directives = 0;
  truncateBytes(String(text || '').replace(/^\uFEFF/, ''), MAX_BYTES).split(/\r\n|\r|\n/).forEach(function (rawLine, i) {
    var line = stripLine(rawLine);
    var m = line.match(/^([a-z][a-z -]*?)\s*:\s*(.*)$/i);
    if (!m) {
      return;
    }
    var key = m[1].toLowerCase();
    key = KEY_ALIASES[key] || key;
    var value = m[2].trim();
    if (key === 'user-agent') {
      directives++;
      if (sawRule) {
        current = { agents: [], rules: [] };
        groups.push(current);
        sawRule = false;
      }
      current.agents.push(agentToken(value));
    } else if (key === 'allow' || key === 'disallow') {
      directives++;
      if (!current) {
        return;
      }
      sawRule = true;
      if (value) {
        current.rules.push({ type: key, pattern: normalisePath(value), text: line, line: i + 1 });
      }
    } else if (key === 'sitemap') {
      directives++;
    }
  });
  return { groups: groups, directives: directives };
}

function stripLine(line) {
  return String(line).replace(/#.*$/, '').trim();
}

/** "Googlebot/2.1" and "googlebot*" both mean the googlebot token; "*" stays "*". */
function agentToken(value) {
  if (/^\*/.test(value)) {
    return '*';
  }
  var m = value.match(/^[a-z_-]+/i);
  return m ? m[0].toLowerCase() : '';
}

/** Same percent-encoding on both sides: raw non-ASCII is encoded and escapes are upper-cased. */
function normalisePath(p) {
  return String(p).replace(/[^\x00-\x7F]+/g, function (s) { return encodeURIComponent(s); })
    .replace(/%[0-9a-f]{2}/gi, function (s) { return s.toUpperCase(); });
}

/** Rules for one crawler: every group naming it, merged; else a fallback token; else the * groups. */
function rulesFor(parsed, crawler) {
  var token = crawler.toLowerCase();
  var tokens = [token].concat(FALLBACK_TOKENS[token] || []);
  if (!IGNORES_STAR[token]) {
    tokens.push('*');
  }
  for (var t = 0; t < tokens.length; t++) {
    var rules = [];
    var named = false;
    parsed.groups.forEach(function (g) {
      if (g.agents.indexOf(tokens[t]) >= 0) {
        named = true;
        rules = rules.concat(g.rules);
      }
    });
    if (named) {
      return { group: tokens[t], rules: rules };
    }
  }
  return { group: '', rules: [] };
}

/** Prefix match with * wildcards and a trailing $ anchor, without a regular expression. */
function patternMatches(pattern, path) {
  var positions = [0];
  for (var i = 0; i < pattern.length; i++) {
    var c = pattern.charAt(i);
    if (c === '$' && i === pattern.length - 1) {
      return positions[positions.length - 1] === path.length;
    }
    var next = [];
    if (c === '*') {
      for (var p = positions[0]; p <= path.length; p++) {
        next.push(p);
      }
    } else {
      for (var k = 0; k < positions.length; k++) {
        if (path.charAt(positions[k]) === c) {
          next.push(positions[k] + 1);
        }
      }
    }
    if (!next.length) {
      return false;
    }
    positions = next;
  }
  return true;
}

/** Longest matching pattern wins; allow wins a tie; no match means allowed. */
function decide(parsed, crawler, rawPath) {
  var path = normalisePath(rawPath);
  var set = rulesFor(parsed, crawler);
  var best = null;
  if (path !== '/robots.txt') {
    set.rules.forEach(function (r) {
      if (!patternMatches(r.pattern, path)) {
        return;
      }
      if (!best || r.pattern.length > best.pattern.length ||
          (r.pattern.length === best.pattern.length && r.type === 'allow' && best.type === 'disallow')) {
        best = r;
      }
    });
  }
  return {
    allowed: !best || best.type === 'allow',
    group: set.group,
    rule: best ? 'line ' + best.line + ': ' + best.text + ' (group ' + set.group + ')'
      : set.group ? 'no matching rule (group ' + set.group + ')' : 'no group applies'
  };
}

function isUnreachable(file) {
  return file.status === 0 || file.status === 429 || file.status >= 500;
}

/** A file that can stand as a baseline: a 200 with rules in it, an empty 200, or a plain 4xx (no file). */
function isUsable(file) {
  if (isUnreachable(file)) {
    return false;
  }
  return file.status !== 200 || !String(file.body).trim() || parseRobots(file.body).directives > 0;
}

function effectiveLines(text) {
  var out = [];
  String(text || '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/).forEach(function (l, i) {
    var s = stripLine(l);
    if (s) {
      out.push({ text: s, line: i + 1 });
    }
  });
  return out;
}

/** Lines present on one side only, counting repeats. Comments and blank lines are ignored. */
function diffLines(before, after) {
  var a = effectiveLines(before);
  var b = effectiveLines(after);
  function minus(x, y) {
    var count = {};
    y.forEach(function (l) { count['k' + l.text] = (count['k' + l.text] || 0) + 1; });
    return x.filter(function (l) {
      if (count['k' + l.text]) {
        count['k' + l.text]--;
        return false;
      }
      return true;
    });
  }
  var removed = minus(a, b);
  var added = minus(b, a);
  var same = !removed.length && !added.length;
  return {
    removed: removed,
    added: added,
    reordered: same && a.map(function (l) { return l.text; }).join('\n') !== b.map(function (l) { return l.text; }).join('\n')
  };
}

/** Baseline tab rows: host, saved at, line number, text. The text column can be copied out to restore the file. */
function parseBaselineRows(values) {
  var out = {};
  for (var i = 1; i < values.length; i++) {
    var host = String(values[i][0] || '').trim();
    if (!host) {
      continue;
    }
    if (!out[host]) {
      out[host] = { saved_at: String(values[i][1] || ''), lines: [] };
    }
    out[host].lines.push(String(values[i][3] === undefined ? '' : values[i][3]));
  }
  Object.keys(out).forEach(function (h) { out[h].body = out[h].lines.join('\n'); delete out[h].lines; });
  return out;
}

function baselineToRows(baseline) {
  var rows = [['Host', 'Saved at', 'Line', 'Text']];
  Object.keys(baseline).sort().forEach(function (h) {
    baseline[h].body.split(/\r\n|\r|\n/).forEach(function (l, i) {
      rows.push([h, baseline[h].saved_at, i + 1, l]);
    });
  });
  return rows;
}

function mergeBaseline(baseline, files, hosts, nowIso) {
  var out = {};
  Object.keys(baseline).forEach(function (h) { out[h] = baseline[h]; });
  hosts.forEach(function (h) {
    out[h] = {
      saved_at: nowIso || new Date().toISOString(),
      body: files[h].status === 200 ? truncateBytes(files[h].body, MAX_BYTES).replace(/^\uFEFF/, '') : ''
    };
  });
  return out;
}

function finding(type, host, crawler, url, detail, extra) {
  extra = extra || {};
  return {
    severity: SEVERITY[type],
    issue: type,
    host: host,
    crawler: crawler,
    url: url,
    detail: detail,
    rule: extra.rule || '',
    baseline: extra.baseline || '',
    next_step: NEXT_STEP[type],
    key: [type, host, crawler, url, extra.key || ''].join('|')
  };
}

/** Short stable fingerprint, so a second edit to an already-changed file counts as new. */
function fingerprint(s) {
  var h = 5381;
  for (var i = 0; i < s.length; i++) {
    h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

/**
 * input: { watch[], files{origin: {status, body, error}}, baseline{origin: {body}}, previous_keys, now_iso }
 * Returns a deterministic report: summary, findings by severity, and the changed lines per host.
 */
function checkAccess(input, config) {
  var findings = [];
  var diffs = [];
  var newBaselineHosts = [];
  var warnings = [];
  var checks = 0;
  var changedChecks = 0;

  input.watch.forEach(function (r) {
    if (r.error) {
      findings.push(finding('watch_error', '', '', r.url, 'Watch row ' + r.row + ': ' + r.error));
    }
  });

  hostsOf(input.watch).forEach(function (host) {
    var file = input.files[host];
    var base = input.baseline[host];
    var rows = input.watch.filter(function (r) { return r.origin === host; });
    var nChecks = rows.length * config.crawlers.length;

    if (isUnreachable(file)) {
      findings.push(finding('file_unreachable', host, '', host + '/robots.txt',
        (file.status ? 'returns ' + file.status : 'no response: ' + (file.error || 'unknown error')) +
        '; ' + nChecks + ' access check(s) skipped'));
      return;
    }
    var body = file.status === 200 ? file.body : '';
    var parsed = parseRobots(body);
    if (!isUsable(file)) {
      findings.push(finding('not_a_robots_file', host, '', host + '/robots.txt',
        'returns 200 with no user-agent, allow, disallow or sitemap line'));
    }
    if (file.status !== 200 && base && effectiveLines(base.body).length) {
      findings.push(finding('file_missing', host, '', host + '/robots.txt',
        (file.error || 'returns ' + file.status) + '; the baseline has ' + effectiveLines(base.body).length + ' lines'));
    }
    if (file.status === 401 || file.status === 403) {
      warnings.push(host + ' refuses robots.txt with ' + file.status + '. Google reads that as no restrictions, but it may be a firewall refusing this script only. Open the address in a browser.');
    }
    if (byteLength(body) > MAX_BYTES) {
      findings.push(finding('file_too_large', host, '', host + '/robots.txt',
        Math.round(byteLength(body) / 1024) + ' KiB; rules past 500 KiB are ignored'));
    }
    if (!base && isUsable(file)) {
      newBaselineHosts.push(host);
    }
    var parsedBase = base ? parseRobots(base.body) : null;

    var hostChanged = 0;
    config.crawlers.forEach(function (crawler) {
      var root = decide(parsed, crawler, '/');
      var probe = decide(parsed, crawler, PROBE_PATH);
      var siteBlocked = !root.allowed && !probe.allowed;
      var hit = 0;
      rows.forEach(function (r) {
        checks++;
        var now = decide(parsed, crawler, r.path);
        var was = parsedBase ? decide(parsedBase, crawler, r.path) : null;
        var changed = !!was && was.allowed !== now.allowed;
        if (changed) {
          hostChanged++;
        }
        var extra = { rule: now.rule, baseline: was ? (was.allowed ? 'allowed' : 'blocked') : 'none yet' };
        if (r.expected === 'allow' && !now.allowed) {
          hit++;
          if (!siteBlocked) {
            findings.push(finding('url_blocked', host, crawler, r.url,
              changed ? 'blocked; the baseline allowed it' : 'blocked', extra));
          }
        } else if (r.expected === 'block' && now.allowed) {
          findings.push(finding('block_lifted', host, crawler, r.url,
            changed ? 'crawlable; the baseline blocked it' : 'crawlable', extra));
        }
      });
      if (siteBlocked) {
        var wasRoot = parsedBase ? decide(parsedBase, crawler, '/').allowed : null;
        findings.push(finding('site_blocked', host, crawler, host + '/',
          'home page and unlisted paths are blocked, with ' + hit + ' of your must-crawl URLs',
          { rule: root.rule, baseline: wasRoot === null ? 'none yet' : wasRoot ? 'allowed' : 'blocked' }));
      }
    });
    changedChecks += hostChanged;

    if (base && isUsable(file)) {
      var d = diffLines(base.body, body);
      if (d.removed.length || d.added.length || d.reordered) {
        diffs.push({ host: host, removed: d.removed, added: d.added, reordered: d.reordered });
        findings.push(finding('rules_changed', host, '', host + '/robots.txt',
          d.reordered ? 'same lines in a different order; ' + hostChanged + ' of ' + nChecks + ' answers changed'
            : d.removed.length + ' line(s) removed, ' + d.added.length + ' added; ' + hostChanged + ' of ' + nChecks + ' answers changed',
          { key: fingerprint(effectiveLines(body).map(function (l) { return l.text; }).join('\n')) }));
      }
    }
  });

  if (newBaselineHosts.length) {
    warnings.push('First baseline saved for ' + newBaselineHosts.join(', ') + '. Read the findings below before you trust it: a rule that was already wrong is in the baseline too.');
  }
  var prev = {};
  (input.previous_keys || []).forEach(function (k) { prev[k] = true; });
  findings.forEach(function (f) { f.is_new = !prev[f.key]; });
  findings.sort(function (a, b) {
    return a.severity - b.severity || cmp(a.host, b.host) ||
      config.crawlers.indexOf(a.crawler) - config.crawlers.indexOf(b.crawler) || cmp(a.url, b.url);
  });
  var currentKeys = findings.map(function (f) { return f.key; }).sort();
  var resolved = (input.previous_keys || []).filter(function (k) { return currentKeys.indexOf(k) < 0; }).length;
  var byIssue = {};
  findings.forEach(function (f) { byIssue[f.issue] = (byIssue[f.issue] || 0) + 1; });
  return {
    summary: {
      version: VERSION,
      run_at: input.now_iso,
      hosts: hostsOf(input.watch).length,
      watched_urls: input.watch.filter(function (r) { return !r.error; }).length,
      crawlers: config.crawlers,
      checks: checks,
      answers_changed: changedChecks,
      findings: findings.length,
      new_findings: findings.filter(function (f) { return f.is_new; }).length,
      resolved: resolved,
      by_issue: byIssue,
      warnings: warnings
    },
    findings: findings,
    diffs: diffs,
    new_baseline_hosts: newBaselineHosts,
    current_keys: currentKeys
  };
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Email at once when a finding is new or has cleared; otherwise one heartbeat a day. */
function shouldEmail(result, lastEmailDay, today) {
  return result.summary.new_findings > 0 || result.summary.resolved > 0 || lastEmailDay !== today;
}

function countText(obj) {
  return Object.keys(obj).sort(function (a, b) { return SEVERITY[a] - SEVERITY[b]; })
    .map(function (k) { return k + ': ' + obj[k]; }).join(', ') || 'none';
}

function subjectLine(result) {
  var s = result.summary;
  if (!s.findings) {
    return 'robots.txt watch: no change, ' + s.checks + ' access checks as expected';
  }
  var top = result.findings[0];
  return 'robots.txt watch: ' + top.issue + (top.crawler ? ' for ' + top.crawler : '') +
    (top.host ? ' on ' + top.host.replace(/^https?:\/\//, '') : '') +
    ' (' + s.findings + ' finding(s), ' + s.new_findings + ' new)';
}

function diffText(diffs) {
  var lines = [];
  diffs.forEach(function (d) {
    d.removed.slice(0, 20).forEach(function (l) { lines.push(d.host + ' removed (was line ' + l.line + '): ' + l.text); });
    d.added.slice(0, 20).forEach(function (l) { lines.push(d.host + ' added (line ' + l.line + '): ' + l.text); });
    var more = Math.max(0, d.removed.length - 20) + Math.max(0, d.added.length - 20);
    if (more) {
      lines.push(d.host + ': ' + more + ' more changed line(s)');
    }
    if (d.reordered) {
      lines.push(d.host + ': same lines, different order');
    }
  });
  return lines;
}

function renderTextSummary(result) {
  var s = result.summary;
  var lines = [
    'robots.txt crawl access watch ' + s.version,
    'Run at: ' + s.run_at,
    'Checked: ' + s.watched_urls + ' URL(s) on ' + s.hosts + ' host(s) for ' + s.crawlers.join(', ') + ' (' + s.checks + ' access checks)',
    'Answers that differ from the baseline: ' + s.answers_changed,
    'Findings: ' + s.findings + ', ' + s.new_findings + ' new, ' + s.resolved + ' cleared since the last run (' + countText(s.by_issue) + ')'
  ];
  s.warnings.forEach(function (w) { lines.push('Note: ' + w); });
  lines.push('');
  if (!s.findings) {
    lines.push('Every watched URL is crawlable or blocked as you expect, and no rule has changed. This is the heartbeat: if it stops arriving, the check has stopped.');
  }
  result.findings.slice(0, 30).forEach(function (f) {
    lines.push((f.is_new ? 'NEW ' : '') + '[' + f.issue + '] ' + (f.crawler ? f.crawler + ' ' : '') + f.url + ' - ' + f.detail +
      (f.rule ? ' | ' + f.rule : ''));
  });
  if (result.findings.length > 30) {
    lines.push('... and ' + (result.findings.length - 30) + ' more on the Output tab.');
  }
  var d = diffText(result.diffs);
  if (d.length) {
    lines.push('', 'Changed lines against the baseline:');
    lines = lines.concat(d);
  }
  return lines.join('\n');
}

/** Stops a value from a fetched file or a pasted URL being read as a formula. */
function safeCell(v) {
  return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v;
}

/* --------------------------------------------------------------- writing */

var OUTPUT_HEADERS = ['Severity', 'Issue', 'New', 'Host', 'Crawler', 'URL', 'Detail', 'Baseline', 'Deciding rule', 'Next step'];

function writeRows_(sheet, startRow, rows) {
  if (rows.length) {
    sheet.getRange(startRow, 1, rows.length, rows[0].length).setValues(rows.map(function (r) { return r.map(safeCell); }));
  }
}

function writeOutput_(ss, result) {
  var sheet = ss.getSheetByName(TABS.OUTPUT) || ss.insertSheet(TABS.OUTPUT);
  sheet.clear();
  var s = result.summary;
  var header = [
    ['robots.txt crawl access watch', s.version],
    ['Run at', s.run_at],
    ['URLs / hosts / access checks', s.watched_urls + ' / ' + s.hosts + ' / ' + s.checks],
    ['Answers that differ from the baseline', s.answers_changed],
    ['Findings (new, cleared)', s.findings + ' (' + s.new_findings + ', ' + s.resolved + ')'],
    ['By issue', countText(s.by_issue)],
    ['Changed lines', diffText(result.diffs).join('\n') || 'none'],
    ['Notes', s.warnings.join(' | ') || 'none'],
    ['', '']
  ];
  writeRows_(sheet, 1, header);
  var start = header.length + 1;
  writeRows_(sheet, start, [OUTPUT_HEADERS]);
  if (!result.findings.length) {
    writeRows_(sheet, start + 1, [['', 'No findings. ' + s.checks + ' access checks as expected.']]);
    return;
  }
  writeRows_(sheet, start + 1, result.findings.map(function (f) {
    return [f.severity, f.issue, f.is_new ? 'yes' : '', f.host, f.crawler, f.url, f.detail, f.baseline, f.rule, f.next_step];
  }));
}

function writeBaseline_(ss, baseline) {
  var sheet = ss.getSheetByName(TABS.BASELINE) || ss.insertSheet(TABS.BASELINE);
  sheet.clear();
  writeRows_(sheet, 1, baselineToRows(baseline));
}

function appendHistory_(ss, result) {
  var sheet = ss.getSheetByName(TABS.HISTORY) || ss.insertSheet(TABS.HISTORY);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['Run at', 'Hosts', 'URLs', 'Access checks', 'Answers changed', 'Findings', 'New', 'Cleared', 'By issue']);
  }
  var s = result.summary;
  sheet.appendRow([s.run_at, s.hosts, s.watched_urls, s.checks, s.answers_changed, s.findings, s.new_findings, s.resolved, countText(s.by_issue)]);
}

if (typeof module !== 'undefined') {
  module.exports = {
    normaliseConfig: normaliseConfig, parseWatchRows: parseWatchRows, fetchRobots: fetchRobots,
    parseRobots: parseRobots, decide: decide, patternMatches: patternMatches, isUsable: isUsable,
    diffLines: diffLines, parseBaselineRows: parseBaselineRows, baselineToRows: baselineToRows,
    mergeBaseline: mergeBaseline, checkAccess: checkAccess, shouldEmail: shouldEmail,
    subjectLine: subjectLine, renderTextSummary: renderTextSummary, safeCell: safeCell,
    truncateBytes: truncateBytes, byteLength: byteLength, MAX_BYTES: MAX_BYTES
  };
}
