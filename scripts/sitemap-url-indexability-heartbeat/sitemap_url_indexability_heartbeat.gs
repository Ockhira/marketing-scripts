/**
 * Sitemap URL indexability heartbeat  v0.1.0
 * https://github.com/amit-labs/ockhira-automation-lab
 *
 * Reads the site's own robots.txt and XML sitemap, fetches each listed URL
 * without following redirects, and reports every URL the sitemap asks Google
 * to index that the site itself contradicts: blocked by robots.txt, 404/410,
 * 5xx, redirected, noindex (meta or X-Robots-Tag) or canonicalised elsewhere.
 *
 * Reads public URLs and writes to this spreadsheet only. It never edits the
 * site, the sitemap or Search Console. Email goes only to the Config recipient.
 *
 * Pure engine functions (no Apps Script services) sit in the middle section
 * so they can be tested under Node; see tests/run_fixture_test.js.
 */

var TABS = {
  README: 'README',
  CONFIG: 'Config',
  OUTPUT: 'Output',
  HISTORY: 'History',
  VERSION: 'Version'
};

var VERSION = 'v0.1.0';

var CONFIG_DEFAULTS = {
  sitemap_url: '',
  robots_url: '',
  user_agent_token: 'googlebot',
  max_urls_per_run: 300,
  fetch_batch_size: 20,
  max_redirect_hops: 3,
  max_html_bytes: 300000,
  max_child_sitemaps: 20,
  email_recipient: '',
  email_only_when_issues: 'no'
};

var SEVERITY = {
  robots_blocked: 1,
  not_found: 2,
  server_error: 3,
  fetch_error: 4,
  noindex: 5,
  redirect: 6,
  canonical_elsewhere: 7,
  unexpected_status: 8,
  lastmod_in_future: 9,
  off_host: 10,
  duplicate_in_sitemap: 11
};

var NEXT_STEP = {
  robots_blocked: 'Google cannot crawl this URL. Either remove it from the sitemap or remove the robots.txt rule that blocks it; check which first.',
  not_found: 'Remove the URL from the sitemap, or restore the page if it was deleted by mistake.',
  server_error: 'Re-check by hand. If it repeats on the next run, raise it with whoever runs the server.',
  fetch_error: 'The request failed before a status came back. Re-check by hand; repeated failures usually mean a firewall or bot block.',
  noindex: 'Decide which signal is wrong: drop the noindex if the page should rank, or drop the URL from the sitemap if it should not.',
  redirect: 'List the final URL in the sitemap instead of the redirecting one.',
  canonical_elsewhere: 'The page names another URL as canonical. List that URL in the sitemap, or fix the canonical tag.',
  unexpected_status: 'Check the response by hand; the sitemap should list only URLs that return 200.',
  lastmod_in_future: 'Fix the lastmod value; dates in the future suggest the generator writes the wrong time zone or a placeholder.',
  off_host: 'Confirm this URL belongs in this sitemap. Cross-host URLs need the other host verified in the same Search Console property.',
  duplicate_in_sitemap: 'Remove the duplicate entry.'
};

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Sitemap heartbeat')
    .addItem('Check the sitemap now', 'runHeartbeat')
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
  var props = PropertiesService.getDocumentProperties();
  var robotsUrl = config.robots_url || robotsUrlFor(config.sitemap_url);

  var robotsResp = fetchOne_(robotsUrl);
  var robots = robotsFromResponse(robotsResp.status, robotsResp.body);

  var entries = collectSitemapEntries_(config);
  var cursor = Number(props.getProperty('cursor') || 0);
  var win = pickWindow(entries.length, cursor, config.max_urls_per_run);

  var responses = {};
  var slice = win.indexes.map(function (i) { return entries[i].loc; });
  for (var b = 0; b < slice.length; b += config.fetch_batch_size) {
    var batch = slice.slice(b, b + config.fetch_batch_size);
    var raw = UrlFetchApp.fetchAll(batch.map(function (u) { return requestFor_(u); }));
    batch.forEach(function (u, k) {
      responses[u] = responseFrom_(raw[k], config);
      responses[u].chain = followChain_(u, responses[u], config);
    });
  }

  var result = checkSitemap({
    sitemap_url: config.sitemap_url,
    entries: entries,
    window: win,
    robots: robots,
    responses: responses,
    now_iso: new Date().toISOString()
  }, config);

  props.setProperty('cursor', String(win.next_cursor));
  writeOutput_(ss, result);
  appendHistory_(ss, result);

  var send = config.email_recipient &&
    !(config.email_only_when_issues === 'yes' && result.summary.issues === 0);
  if (send) {
    MailApp.sendEmail(config.email_recipient, subjectLine(result), renderTextSummary(result));
  }
}

function requestFor_(url) {
  return { url: url, method: 'get', followRedirects: false, muteHttpExceptions: true,
    headers: { 'Accept': 'text/html,application/xhtml+xml' } };
}

function fetchOne_(url) {
  try {
    var r = UrlFetchApp.fetch(url, { followRedirects: true, muteHttpExceptions: true });
    return { status: r.getResponseCode(), body: r.getContentText() };
  } catch (e) {
    return { status: 0, body: '', error: String(e) };
  }
}

function responseFrom_(r, config) {
  var headers = {};
  var all = r.getAllHeaders();
  Object.keys(all).forEach(function (k) { headers[k.toLowerCase()] = String(all[k]); });
  var type = headers['content-type'] || '';
  var body = '';
  if (/html/i.test(type)) {
    body = r.getContentText().slice(0, config.max_html_bytes);
  }
  return { status: r.getResponseCode(), headers: headers, body: body };
}

function followChain_(url, first, config) {
  var chain = [];
  var current = url;
  var resp = first;
  for (var hop = 0; hop < config.max_redirect_hops; hop++) {
    if (resp.status < 300 || resp.status >= 400 || !resp.headers.location) {
      break;
    }
    var next = resolveUrl(resp.headers.location, current);
    var r;
    try {
      r = UrlFetchApp.fetch(next, requestFor_(next));
    } catch (e) {
      chain.push({ url: next, status: 0 });
      break;
    }
    resp = responseFrom_(r, config);
    chain.push({ url: next, status: resp.status });
    current = next;
  }
  return chain;
}

function collectSitemapEntries_(config) {
  var top = fetchOne_(config.sitemap_url);
  if (top.status !== 200) {
    throw new Error('The sitemap returned status ' + top.status + ': ' + config.sitemap_url);
  }
  var parsed = parseSitemapXml(top.body);
  if (parsed.type === 'urlset') {
    return parsed.entries;
  }
  var entries = [];
  parsed.entries.slice(0, config.max_child_sitemaps).forEach(function (child) {
    var c = fetchOne_(child.loc);
    if (c.status === 200) {
      entries = entries.concat(parseSitemapXml(c.body).entries);
    } else {
      entries.push({ loc: child.loc, lastmod: '', child_sitemap_error: c.status });
    }
  });
  return entries;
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

/* ----------------------------------------------------------- pure engine */

function normaliseConfig(supplied) {
  var c = {};
  Object.keys(CONFIG_DEFAULTS).forEach(function (k) {
    var v = supplied && supplied[k] !== undefined && supplied[k] !== '' ? supplied[k] : CONFIG_DEFAULTS[k];
    c[k] = typeof CONFIG_DEFAULTS[k] === 'number' ? Number(v) : String(v).trim();
    if (typeof CONFIG_DEFAULTS[k] === 'number' && !(c[k] > 0)) {
      throw new Error('Config ' + k + ' must be a positive number, got: ' + v);
    }
  });
  c.user_agent_token = c.user_agent_token.toLowerCase();
  c.email_only_when_issues = c.email_only_when_issues.toLowerCase();
  if (!/^https?:\/\//i.test(c.sitemap_url)) {
    throw new Error('Config sitemap_url must be a full http(s) URL.');
  }
  return c;
}

function decodeXml(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
}

function parseSitemapXml(xml) {
  var isIndex = /<sitemapindex[\s>]/i.test(xml);
  var blockRe = isIndex ? /<sitemap[\s>][\s\S]*?<\/sitemap>/gi : /<url[\s>][\s\S]*?<\/url>/gi;
  var blocks = xml.match(blockRe) || [];
  if (!isIndex && !/<urlset[\s>]/i.test(xml)) {
    throw new Error('The sitemap is neither a <urlset> nor a <sitemapindex>.');
  }
  var entries = [];
  blocks.forEach(function (b) {
    var loc = b.match(/<loc>([\s\S]*?)<\/loc>/i);
    var lastmod = b.match(/<lastmod>([\s\S]*?)<\/lastmod>/i);
    if (loc) {
      entries.push({ loc: decodeXml(loc[1]), lastmod: lastmod ? decodeXml(lastmod[1]) : '' });
    }
  });
  return { type: isIndex ? 'index' : 'urlset', entries: entries };
}

function robotsUrlFor(url) {
  var m = String(url).match(/^(https?:\/\/[^\/?#]+)/i);
  return m ? m[1] + '/robots.txt' : '';
}

/**
 * Parses robots.txt into groups. Status handling follows Google's documented
 * behaviour: 4xx means no restrictions; 5xx or no response is treated here as
 * "unknown" and reported, never guessed.
 */
function robotsFromResponse(status, body) {
  if (status >= 400 && status < 500) {
    return { state: 'absent', groups: [] };
  }
  if (status !== 200) {
    return { state: 'unreachable', status: status, groups: [] };
  }
  return { state: 'ok', groups: parseRobots(body) };
}

function parseRobots(text) {
  var groups = [];
  var current = null;
  var lastWasAgent = false;
  String(text).split(/\r?\n/).forEach(function (line) {
    var clean = line.replace(/#.*$/, '').trim();
    var m = clean.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) {
      return;
    }
    var field = m[1].toLowerCase();
    var value = m[2].trim();
    if (field === 'user-agent') {
      if (!lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      return;
    }
    lastWasAgent = false;
    if (current && (field === 'allow' || field === 'disallow')) {
      if (value !== '') {
        current.rules.push({ allow: field === 'allow', path: value });
      }
    }
  });
  return groups;
}

function rulesFor(groups, token) {
  var specific = [];
  var star = [];
  groups.forEach(function (g) {
    g.agents.forEach(function (a) {
      if (a === token) {
        specific = specific.concat(g.rules);
      } else if (a === '*') {
        star = star.concat(g.rules);
      }
    });
  });
  return specific.length || groups.some(function (g) { return g.agents.indexOf(token) >= 0; }) ? specific : star;
}

function patternMatches(pattern, path) {
  var anchored = pattern.charAt(pattern.length - 1) === '$';
  var body = anchored ? pattern.slice(0, -1) : pattern;
  var re = '^' + body.split('*').map(function (part) {
    return part.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }).join('.*') + (anchored ? '$' : '');
  return new RegExp(re).test(path);
}

/** Longest matching rule wins; on equal length, allow wins (Google's documented order). */
function robotsDecision(robots, token, url) {
  if (robots.state !== 'ok') {
    return { allowed: true, rule: '' };
  }
  var m = String(url).match(/^https?:\/\/[^\/?#]+([^#]*)/i);
  var path = m && m[1] ? m[1] : '/';
  var best = null;
  rulesFor(robots.groups, token).forEach(function (r) {
    if (!patternMatches(r.path, path)) {
      return;
    }
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow && !best.allow)) {
      best = r;
    }
  });
  return { allowed: !best || best.allow, rule: best ? (best.allow ? 'Allow: ' : 'Disallow: ') + best.path : '' };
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

function normaliseUrl(u) {
  var m = String(u).trim().match(/^(https?):\/\/([^\/?#]+)([^#]*)/i);
  if (!m) {
    return String(u).trim();
  }
  var scheme = m[1].toLowerCase();
  var host = m[2].toLowerCase().replace(scheme === 'https' ? /:443$/ : /:80$/, '');
  return scheme + '://' + host + (m[3] || '/');
}

function hostOf(u) {
  var m = String(u).match(/^https?:\/\/([^\/?#:]+)/i);
  return m ? m[1].toLowerCase() : '';
}

function attr(tag, name) {
  var re = new RegExp('\\b' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i');
  var m = tag.match(re);
  return m ? (m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4]) : null;
}

/** Reads the robots meta tags and the canonical link from served HTML. */
function htmlSignals(html, token) {
  var out = { noindex_meta: '', canonical: '' };
  var head = String(html).split(/<\/head>/i)[0];
  (head.match(/<meta\b[^>]*>/gi) || []).forEach(function (tag) {
    var name = (attr(tag, 'name') || '').toLowerCase();
    var content = (attr(tag, 'content') || '').toLowerCase();
    if ((name === 'robots' || name === token) && /\b(noindex|none)\b/.test(content)) {
      out.noindex_meta = name + ': ' + content;
    }
  });
  (head.match(/<link\b[^>]*>/gi) || []).forEach(function (tag) {
    var rel = (attr(tag, 'rel') || '').toLowerCase().split(/\s+/);
    if (rel.indexOf('canonical') >= 0 && !out.canonical) {
      out.canonical = attr(tag, 'href') || '';
    }
  });
  return out;
}

/** X-Robots-Tag may be bare ("noindex") or scoped ("googlebot: noindex"). */
function headerNoindex(value, token) {
  if (!value) {
    return '';
  }
  var hit = '';
  String(value).split(/\s*,\s*(?=[a-z-]+\s*:)|\n/i).forEach(function (part) {
    var scoped = part.match(/^\s*([a-z0-9_-]+)\s*:\s*(.*)$/i);
    var agent = scoped && !/^(noindex|none|nofollow|max-|noarchive|nosnippet|unavailable_after)/i.test(scoped[1]) ? scoped[1].toLowerCase() : '';
    var directives = agent ? scoped[2] : part;
    if ((!agent || agent === token) && /\b(noindex|none)\b/i.test(directives)) {
      hit = part.trim();
    }
  });
  return hit;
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

function issue(entry, type, detail) {
  return { url: entry.loc, issue: type, severity: SEVERITY[type], detail: detail,
    lastmod: entry.lastmod || '', next_step: NEXT_STEP[type] };
}

function classifyEntry(entry, resp, robots, config, sitemapHost, nowIso) {
  var out = [];
  var rd = robotsDecision(robots, config.user_agent_token, entry.loc);
  if (!rd.allowed) {
    out.push(issue(entry, 'robots_blocked', rd.rule));
  }
  if (hostOf(entry.loc) !== sitemapHost) {
    out.push(issue(entry, 'off_host', hostOf(entry.loc)));
  }
  if (entry.lastmod && entry.lastmod.slice(0, 10) > nowIso.slice(0, 10)) {
    out.push(issue(entry, 'lastmod_in_future', entry.lastmod));
  }
  if (!resp || !resp.status) {
    out.push(issue(entry, 'fetch_error', resp && resp.error ? resp.error : 'no response'));
    return out;
  }
  var s = resp.status;
  var headers = resp.headers || {};
  if (s === 404 || s === 410) {
    out.push(issue(entry, 'not_found', String(s)));
  } else if (s >= 500) {
    out.push(issue(entry, 'server_error', String(s)));
  } else if (s >= 300 && s < 400) {
    var chain = resp.chain || [];
    var last = chain.length ? chain[chain.length - 1] : null;
    var target = headers.location ? resolveUrl(headers.location, entry.loc) : '(no Location header)';
    out.push(issue(entry, 'redirect', s + ' to ' + target +
      (last ? '; final ' + last.status + ' at ' + last.url + ' after ' + chain.length + ' hop(s)' : '')));
  } else if (s !== 200) {
    out.push(issue(entry, 'unexpected_status', String(s)));
  }
  if (s === 200) {
    var h = headerNoindex(headers['x-robots-tag'], config.user_agent_token);
    var sig = htmlSignals(resp.body || '', config.user_agent_token);
    if (h || sig.noindex_meta) {
      out.push(issue(entry, 'noindex', h ? 'X-Robots-Tag ' + h : 'meta ' + sig.noindex_meta));
    }
    if (sig.canonical) {
      var canon = normaliseUrl(resolveUrl(sig.canonical, entry.loc));
      if (canon !== normaliseUrl(entry.loc)) {
        out.push(issue(entry, 'canonical_elsewhere', canon));
      }
    }
  }
  return out;
}

/**
 * input: { sitemap_url, entries[{loc,lastmod}], window, robots, responses{url:resp}, now_iso }
 * Returns a deterministic report: summary plus issues sorted by severity then URL.
 */
function checkSitemap(input, config) {
  var sitemapHost = hostOf(input.sitemap_url);
  var seen = {};
  var issues = [];
  var warnings = [];
  input.entries.forEach(function (e) {
    var key = normaliseUrl(e.loc);
    seen[key] = (seen[key] || 0) + 1;
    if (seen[key] === 2) {
      issues.push(issue(e, 'duplicate_in_sitemap', 'listed more than once'));
    }
    if (e.child_sitemap_error !== undefined) {
      warnings.push('Child sitemap returned ' + e.child_sitemap_error + ': ' + e.loc);
    }
  });
  input.window.indexes.forEach(function (i) {
    var e = input.entries[i];
    if (e.child_sitemap_error !== undefined) {
      return;
    }
    issues = issues.concat(classifyEntry(e, input.responses[e.loc], input.robots, config, sitemapHost, input.now_iso));
  });
  issues.sort(function (a, b) {
    return a.severity - b.severity || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0);
  });

  if (input.robots.state === 'unreachable') {
    warnings.push('robots.txt returned ' + input.robots.status + '; robots rules were not checked this run. Google pauses crawling when robots.txt returns a server error.');
  }
  if (!input.window.full_coverage) {
    warnings.push('Checked ' + input.window.checked + ' of ' + input.window.total + ' URLs, starting at #' + (input.window.start + 1) + '. The next run continues from #' + (input.window.next_cursor + 1) + '.');
  }
  var lastmods = input.entries.map(function (e) { return e.lastmod; }).filter(Boolean);
  if (lastmods.length > 10 && lastmods.every(function (l) { return l === lastmods[0]; })) {
    warnings.push('Every lastmod in the sitemap is the same value (' + lastmods[0] + '). The generator probably stamps the build time, which makes lastmod useless as a change signal.');
  }

  var byIssue = {};
  var urlsWithIssue = {};
  issues.forEach(function (x) {
    byIssue[x.issue] = (byIssue[x.issue] || 0) + 1;
    urlsWithIssue[x.url] = true;
  });
  return {
    summary: {
      version: VERSION,
      run_at: input.now_iso,
      sitemap_url: input.sitemap_url,
      robots_state: input.robots.state,
      urls_in_sitemap: input.entries.length,
      urls_checked: input.window.checked,
      urls_with_issues: Object.keys(urlsWithIssue).length,
      issues: issues.length,
      by_issue: byIssue,
      warnings: warnings
    },
    issues: issues
  };
}

function countText(obj) {
  return Object.keys(obj).sort(function (a, b) { return SEVERITY[a] - SEVERITY[b]; })
    .map(function (k) { return k + ': ' + obj[k]; }).join(', ') || 'none';
}

function subjectLine(result) {
  var s = result.summary;
  return 'Sitemap heartbeat: ' + (s.issues ? s.urls_with_issues + ' URL(s) with issues' : 'no issues') +
    ' (' + s.urls_checked + ' of ' + s.urls_in_sitemap + ' checked)';
}

function renderTextSummary(result) {
  var s = result.summary;
  var lines = [
    'Sitemap URL indexability heartbeat ' + s.version,
    'Sitemap: ' + s.sitemap_url,
    'Run at: ' + s.run_at,
    'URLs checked: ' + s.urls_checked + ' of ' + s.urls_in_sitemap,
    'robots.txt: ' + s.robots_state,
    'Issues: ' + s.issues + ' on ' + s.urls_with_issues + ' URL(s) (' + countText(s.by_issue) + ')'
  ];
  s.warnings.forEach(function (w) { lines.push('Warning: ' + w); });
  lines.push('');
  if (!s.issues) {
    lines.push('No issues found. This email is the heartbeat: if it stops arriving, the check has stopped running.');
  }
  result.issues.slice(0, 30).forEach(function (x) {
    lines.push('[' + x.issue + '] ' + x.url + ' - ' + x.detail);
  });
  if (result.issues.length > 30) {
    lines.push('... and ' + (result.issues.length - 30) + ' more in the Output tab.');
  }
  return lines.join('\n');
}

/* --------------------------------------------------------------- writing */

var OUTPUT_HEADERS = ['Severity', 'Issue', 'URL', 'Detail', 'lastmod', 'Next step'];

function writeOutput_(ss, result) {
  var sheet = ss.getSheetByName(TABS.OUTPUT) || ss.insertSheet(TABS.OUTPUT);
  sheet.clear();
  var s = result.summary;
  var header = [
    ['Sitemap URL indexability heartbeat', s.version],
    ['Run at', s.run_at],
    ['Sitemap', s.sitemap_url],
    ['URLs checked / in sitemap', s.urls_checked + ' / ' + s.urls_in_sitemap],
    ['robots.txt', s.robots_state],
    ['Issues (URLs affected)', s.issues + ' (' + s.urls_with_issues + ')'],
    ['By issue', countText(s.by_issue)],
    ['Warnings', s.warnings.join(' | ') || 'none'],
    ['', '']
  ];
  sheet.getRange(1, 1, header.length, 2).setValues(header);
  var startRow = header.length + 1;
  sheet.getRange(startRow, 1, 1, OUTPUT_HEADERS.length).setValues([OUTPUT_HEADERS]);
  if (!result.issues.length) {
    sheet.getRange(startRow + 1, 1, 1, 2).setValues([['', 'No issues. The check ran on ' + s.urls_checked + ' URLs.']]);
    return;
  }
  var body = result.issues.map(function (x) {
    return [x.severity, x.issue, x.url, x.detail, x.lastmod, x.next_step];
  });
  sheet.getRange(startRow + 1, 1, body.length, OUTPUT_HEADERS.length).setValues(body);
}

function appendHistory_(ss, result) {
  var sheet = ss.getSheetByName(TABS.HISTORY) || ss.insertSheet(TABS.HISTORY);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['Run at', 'URLs in sitemap', 'URLs checked', 'URLs with issues', 'Issues', 'By issue', 'Warnings']);
  }
  var s = result.summary;
  sheet.appendRow([s.run_at, s.urls_in_sitemap, s.urls_checked, s.urls_with_issues, s.issues,
    countText(s.by_issue), s.warnings.length]);
}

if (typeof module !== 'undefined') {
  module.exports = {
    normaliseConfig: normaliseConfig,
    parseSitemapXml: parseSitemapXml,
    parseRobots: parseRobots,
    robotsFromResponse: robotsFromResponse,
    robotsDecision: robotsDecision,
    htmlSignals: htmlSignals,
    headerNoindex: headerNoindex,
    resolveUrl: resolveUrl,
    normaliseUrl: normaliseUrl,
    pickWindow: pickWindow,
    checkSitemap: checkSitemap,
    renderTextSummary: renderTextSummary,
    subjectLine: subjectLine,
    CONFIG_DEFAULTS: CONFIG_DEFAULTS
  };
}
