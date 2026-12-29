// Singer Names Extension for Mornye v1.0.0
// Post-processing hook: after a download, fetch per-line singer names
// (colorcodedlyrics -> anri-knrb -> kgasa -> genius, same chain as the
// Termux `singer` script), fetch timed TTML from LyricsDB, and write a
// .ttml sidecar next to the audio with singer names as small 60% lines
// before each lead line (Oto renders them small above the lyric).
// Never fails the download: any problem returns success with no sidecar.

var state = { everyLine: false, includeRoman: true };

function initialize(config) {
  var s = (config && config.settings) ? config.settings : (config || {});
  state.everyLine = (s.everyLine === true || s.everyLine === "true");
  state.includeRoman = !(s.includeRoman === false || s.includeRoman === "false");
  log.info("Singer Names extension initialized");
  return true;
}

function cleanup() {}


// ---------- helpers ----------

function decodeEntities(s) {
  return String(s || "")
    .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(parseInt(n, 10)); })
    .replace(/&#x([0-9a-fA-F]+);/g, function (_, n) { return String.fromCharCode(parseInt(n, 16)); })
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

function clean(html) {
  return decodeEntities(String(html || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function esc(s) {
  return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function norm(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9\uac00-\ud7a3\u3040-\u30ff\u4e00-\u9fff]+/g, "");
}

function slug(s) {
  return String(s || "").toLowerCase().replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function parseTimeMs(t) {
  if (!t) return -1;
  t = String(t).trim();
  var m = t.match(/^(?:(\d+):)?(\d+)(?:\.(\d+))?s?$/);
  if (!m) { var f = parseFloat(t); return isNaN(f) ? -1 : Math.round(f * 1000); }
  var mins = m[1] ? parseInt(m[1], 10) : 0;
  var frac = m[3] ? parseFloat("0." + m[3]) : 0;
  return Math.round((mins * 60 + parseInt(m[2], 10) + frac) * 1000);
}

function fmtTime(ms) {
  if (ms < 0) ms = 0;
  var total = ms / 1000, m = Math.floor(total / 60), s = total - m * 60;
  return m + ":" + (s < 10 ? "0" : "") + s.toFixed(3);
}

function attr(tag, name) {
  var m = tag.match(new RegExp(name.replace(":", "\\:") + '="([^"]*)"'));
  return m ? m[1] : "";
}

function httpGet(url) {
  try {
    var r = http.get(url, { "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36" });
    if (r && r.statusCode === 200 && r.body) return String(r.body);
  } catch (e) { log.warn("[SingerNames] GET failed " + url + ": " + String(e)); }
  return null;
}

function extractBackground(inner) {
  var bgTokens = [];
  var start = inner.indexOf('ttm:role="x-bg"');
  while (start !== -1) {
    var tagStart = inner.lastIndexOf("<span", start);
    var depth = 0, pos = tagStart, end = -1;
    while (pos < inner.length) {
      var open = inner.indexOf("<span", pos);
      var close = inner.indexOf("</span>", pos);
      if (close === -1) break;
      if (open !== -1 && open < close) { depth++; pos = open + 5; }
      else { depth--; pos = close + 7; if (depth === 0) { end = pos; break; } }
    }
    if (end === -1) break;
    var block = inner.substring(tagStart, end);
    block = block.substring(block.indexOf(">") + 1);
    var spanRe = /<span\s([^>]*)>([\s\S]*?)<\/span>/g, sm;
    while ((sm = spanRe.exec(block)) !== null) {
      if (attr(sm[1], "ttm:role")) continue;
      var bt2 = decodeEntities(sm[2].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ");
      if (bt2.trim()) bgTokens.push({ begin: parseTimeMs(attr(sm[1], "begin")), end: parseTimeMs(attr(sm[1], "end")), text: bt2 });
    }
    inner = inner.substring(0, tagStart) + inner.substring(end);
    start = inner.indexOf('ttm:role="x-bg"');
  }
  return { inner: inner, bgTokens: bgTokens };
}

// ---------- timed lyrics from LyricsDB ----------

// Returns [{beginMs,endMs,inner,text,roman}] or null. inner keeps word
// spans; x-translation spans are dropped (source is zh-Hans; user rule
// is English-only translation, romanization kept), x-bg kept as-is.
function fetchTimedLines(title, artist) {
  var url = "https://lyricsdb.kollod.dev/api/lyrics/fuzzy?title=" +
    encodeURIComponent(title) + "&artist=" + encodeURIComponent(artist) + "&format=ttml";
  var body = httpGet(url);
  if (!body || body.indexOf("<tt") === -1) return null;
  var lines = [], pRe = /<p\s([^>]*)>([\s\S]*?)<\/p>/g, pm;
  while ((pm = pRe.exec(body)) !== null) {
    var begin = parseTimeMs(attr(pm[1], "begin"));
    var end = parseTimeMs(attr(pm[1], "end"));
    if (begin < 0) continue;
    var extracted = extractBackground(pm[2].replace(/<span[^>]*\/>/g, ""));
    var inner = extracted.inner, roman = "", tokens = [], text = "";
    var spanRe = /<span\s([^>]*)>([\s\S]*?)<\/span>/g, sm, sawSpan = false;
    while ((sm = spanRe.exec(inner)) !== null) {
      sawSpan = true;
      var role = attr(sm[1], "ttm:role");
      var stext = decodeEntities(sm[2].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ");
      if (role === "x-translation") continue;
      if (role === "x-roman") { roman += stext; continue; }
      if (role && role.indexOf("x-bg") === 0) continue;
      if (stext.trim()) tokens.push({ begin: parseTimeMs(attr(sm[1], "begin")),
                    end: parseTimeMs(attr(sm[1], "end")), text: stext });
      text += stext;
    }
    if (!sawSpan) text = decodeEntities(inner.replace(/<[^>]+>/g, ""));
    text = text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    lines.push({ beginMs: begin, endMs: end >= 0 ? end : begin + 4000,
                 inner: inner.trim(), text: text, roman: roman.trim(), tokens: tokens,
                 bgTokens: extracted.bgTokens });
  }
  return lines.length ? lines : null;
}


// ---------- timed lyrics from Zarz (primary), LyricsDB fallback ----------

function zarzTokens(toks) {
  var out = [];
  (toks || []).forEach(function (t, i) {
    var text = String(t.text || "").replace(/\s+/g, " ");
    if (!text.trim()) return;
    if (!t.part && i < toks.length - 1) text += " ";
    out.push({ begin: t.timestamp, end: t.endtime, text: text });
  });
  return out;
}

function fetchTimedLinesZarz(title, artist) {
  var q = encodeURIComponent(title + " " + artist);
  var countries = ["us", "jp"];
  for (var c = 0; c < countries.length; c++) {
    var body = httpGet("https://itunes.apple.com/search?term=" + q +
      "&entity=song&limit=10&country=" + countries[c]);
    if (!body) continue;
    var data; try { data = JSON.parse(body); } catch (e) { continue; }
    var nt = norm(title), na = norm(artist), ids = [];
    (data.results || []).forEach(function (r) {
      var rt = norm(r.trackName || ""), ra = norm(r.artistName || "");
      var ts = rt === nt ? 2 : (rt.indexOf(nt) !== -1 || nt.indexOf(rt) !== -1 ? 1 : 0);
      var as = na && ra.indexOf(na.split(" ")[0]) !== -1 ? 1 : 0;
      if (ts === 2 || (ts === 1 && as === 1)) ids.push({ id: r.trackId, score: ts * 2 + as });
    });
    ids.sort(function (a, b) { return b.score - a.score; });
    for (var i = 0; i < Math.min(ids.length, 4); i++) {
      var lb = httpGet("https://api.zarz.moe/apple-music/lyrics?id=" + ids[i].id + "&v=2");
      if (!lb) continue;
      var ld; try { ld = JSON.parse(lb); } catch (e) { continue; }
      if (!ld.lyrics || !ld.lyrics.length) continue;
      var romanByKey = {};
      var tr = (ld.metadata && ld.metadata.transliterations) || [];
      if (tr.length && tr[0].lines) tr[0].lines.forEach(function (l) { romanByKey[l.key] = l.text; });
      var lines = [];
      ld.lyrics.forEach(function (l) {
        var tokens = zarzTokens(l.text);
        var text = tokens.map(function (t) { return t.text; }).join("").replace(/\s+/g, " ").trim();
        if (!text) return;
        var bgTokens = [];
        (l.backgroundLines || []).forEach(function (bl) {
          bgTokens = bgTokens.concat(zarzTokens(bl.text));
        });
        if (!bgTokens.length && l.backgroundText && l.backgroundText.length)
          bgTokens = zarzTokens(l.backgroundText);
        lines.push({ beginMs: l.timestamp, endMs: l.endtime, inner: "", text: text,
                     roman: (romanByKey[l.key] || "").trim(), tokens: tokens, bgTokens: bgTokens });
      });
      var timedCount = lines.filter(function (l) { return l.beginMs > 0; }).length;
      if (lines.length && timedCount >= lines.length / 2) { log.info("[SingerNames] zarz id=" + ids[i].id + " " + lines.length + " lines"); return lines; }
    }
  }
  return null;
}

function fetchTimed(title, artist) {
  var lines = null;
  try { lines = fetchTimedLinesZarz(title, artist); } catch (e) { log.warn("[SingerNames] zarz: " + String(e)); }
  if (lines) return lines;
  log.info("[SingerNames] zarz miss, LyricsDB fallback");
  return fetchTimedLines(title, artist);
}

// ---------- singer sources (ported from singers-v8.sh) ----------

var SECTION_WORDS = { verse:1, chorus:1, "pre-chorus":1, prechorus:1, bridge:1, intro:1,
  outro:1, refrain:1, hook:1, "post-chorus":1, interlude:1, breakdown:1, drop:1,
  build:1, part:1, rap:1, vocal:1, all:1, both:1, together:1, "ad-lib":1, adlib:1,
  backing:1, harmony:1 };

function htmlToText(page) {
  return decodeEntities(page.replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, ""));
}

function parseBracketText(text) {
  var lines = [], current = null, members = [];
  var rawLines = text.split("\n");
  for (var i = 0; i < rawLines.length; i++) {
    var ln = rawLines[i].trim();
    if (!ln) continue;
    var m = ln.match(/^\[([^\]]{1,80})\]\s*(.*)$/);
    if (m) {
      var tag = m[1].trim(), rest = m[2].trim(), name = null;
      if (tag.indexOf(":") !== -1) {
        var parts = tag.split(":");
        if (SECTION_WORDS[parts[0].trim().toLowerCase()]) name = parts.slice(1).join(":").trim();
      } else if (!SECTION_WORDS[tag.toLowerCase().replace(/[\d\s]/g, "")]) {
        name = tag;
      }
      if (name) {
        name = name.replace(/\s*&\s*/g, " / ").replace(/\s*,\s*/g, " / ");
        current = name;
        name.split(" / ").forEach(function (p) {
          if (p && p.length <= 30 && members.indexOf(p) === -1) members.push(p);
        });
        if (rest) lines.push([current, rest]);
        continue;
      }
      if (rest && current) lines.push([current, rest]);
      continue;
    }
    if (current) lines.push([current, ln]);
  }
  return (lines.length >= 6 && members.length) ? { members: members, columns: [lines] } : null;
}

function parseGeneric(page) {
  var chunks = [], m, re = /data-lyrics-container="true"[^>]*>([\s\S]*?)<\/div>\s*(?:<div class="LyricsFooter|<div class="SongPage|$)/g;
  while ((m = re.exec(page)) !== null) chunks.push(m[1]);
  if (chunks.length) {
    var r = parseBracketText(htmlToText(chunks.join("\n")));
    if (r) return r;
  }
  return parseBracketText(htmlToText(page));
}

function parseCcl(page) {
  var legend = {}, spanRe = /<span[^>]*style="color:\s*(#[0-9a-fA-F]{3,6})[^"]*">([\s\S]*?)<\/span>/g, m;
  var centerPs = page.match(/<p style="text-align: center">[\s\S]*?<\/p>/g) || [];
  centerPs.forEach(function (cp) {
    var sm, re = /<span[^>]*style="color:\s*(#[0-9a-fA-F]{3,6})[^"]*">([\s\S]*?)<\/span>/g;
    while ((sm = re.exec(cp)) !== null) {
      var nm = clean(sm[2]);
      if (nm && nm.length <= 30 && !legend[sm[1].toLowerCase()]) legend[sm[1].toLowerCase()] = nm;
    }
  });
  if (!Object.keys(legend).length) {
    var head = page.indexOf(">Romanization<") !== -1
      ? page.split(">Romanization<")[0] : page.substring(0, 80000);
    while ((m = spanRe.exec(head)) !== null) {
      var name = clean(m[2]);
      if (name && name.length <= 30 && !legend[m[1].toLowerCase()]) legend[m[1].toLowerCase()] = name;
    }
  }
  var members = Object.keys(legend).map(function (k) { return legend[k]; });
  if (!members.length) return null;
  var columns = [];
  page.split("wp-block-column").forEach(function (chunk) {
    var lines = [];
    chunk.split(/<\/p>|<br\s*\/?>/).forEach(function (seg) {
      var names = [], sm, re2 = /<span style="color:\s*(#[0-9a-fA-F]{3,6})[^"]*">([\s\S]*?)<\/span>/g;
      while ((sm = re2.exec(seg)) !== null) {
        var nm = legend[sm[1].toLowerCase()];
        if (nm && names.indexOf(nm) === -1) names.push(nm);
      }
      var t = clean(seg);
      if (!t || t === "Romanization" || t === "Hangul" || t === "Translation") return;
      if (members.indexOf(t) !== -1 || t.length < 2) return;
      lines.push([names.length ? names.join(" / ") : "All", t]);
    });
    if (lines.length >= 8) columns.push(lines);
  });
  return columns.length ? { members: members, columns: columns } : null;
}

function parseAnri(page) {
  var lines = [], members = [], m;
  var re = /<div class="line"[^>]*>([\s\S]*?)<\/div>\s*(?=<div class="line"|<\/div>\s*<\/div>|$)/g;
  while ((m = re.exec(page)) !== null) {
    var mm = m[1].match(/<div class="member[^"]*">([\s\S]*?)<\/div>/);
    var lm = m[1].match(/<div class="lyric">([\s\S]*?)<\/div>/);
    if (!mm || !lm) continue;
    var name = clean(mm[1]).replace(/\s+/g, " ").replace(/^[\/& ]+|[\/& ]+$/g, "");
    if (!name) continue;
    name = name.split(" & ").map(function (part) {
      return part.split(" / ").map(function (w) {
        return w === w.toUpperCase() ? w.charAt(0) + w.slice(1).toLowerCase() : w;
      }).join(" / ");
    }).join(" & ");
    var t = clean(lm[1]);
    if (!t) continue;
    lines.push([name, t]);
    name.split(/\s*(?:&|\/)\s*/).forEach(function (p) {
      if (p && members.indexOf(p) === -1) members.push(p);
    });
  }
  return (lines.length >= 6 && members.length) ? { members: members, columns: [lines] } : null;
}

function srcCcl(title, artist) {
  var q = encodeURIComponent(artist + " " + title);
  var body = httpGet("https://colorcodedlyrics.com/wp-json/wp/v2/search?search=" + q + "&per_page=20");
  if (!body) return null;
  var data; try { data = JSON.parse(body); } catch (e) { return null; }
  var na = norm(artist), nt = norm(title), best = null, bestScore = -1;
  data.forEach(function (hit) {
    var t = norm(decodeEntities(hit.title || ""));
    if (t.indexOf("profile") !== -1 || t.indexOf("lyricsindex") !== -1 || t === "index") return;
    var score = (t.indexOf(nt) !== -1 ? 2 : 0) + (t.indexOf(na) !== -1 ? 1 : 0);
    if (t.indexOf("englishver") !== -1 && nt.indexOf("english") === -1) score -= 2;
    if (score > bestScore) { best = hit; bestScore = score; }
  });
  if (!best || bestScore < 2) return null;
  var page = httpGet(best.url);
  if (!page) return null;
  var r = parseCcl(page);
  return r ? { url: best.url, data: r } : null;
}

function srcAnri(title, artist) {
  var a = slug(artist.replace(/\([^)]*\)/g, "")), t = slug(title);
  var urls = ["https://anri-knrb.com/en/" + a + "-" + t + "-color-coded-lyrics-romanized/",
              "https://anri-knrb.com/en/" + a + "-" + t + "-color-coded-lyrics/",
              "https://anri-knrb.com/" + a + "-" + t + "-color-coded-lyrics-romanized/"];
  for (var i = 0; i < urls.length; i++) {
    var page = httpGet(urls[i]);
    if (!page || page.indexOf('class="lyrics"') === -1) continue;
    var mt = page.match(/<title>([\s\S]*?)<\/title>/);
    if (mt && norm(clean(mt[1])).indexOf(norm(title)) === -1) continue;
    var r = parseAnri(page);
    if (r) return { url: urls[i], data: r };
  }
  return null;
}

function srcKgasa(title, artist) {
  var urls = ["https://kgasa.com/" + slug(artist) + "-" + slug(title) + "/",
              "https://kgasa.com/" + slug(title) + "-" + slug(artist) + "/"];
  for (var i = 0; i < urls.length; i++) {
    var page = httpGet(urls[i]);
    if (page && page.indexOf("[") !== -1) {
      var r = parseGeneric(page);
      if (r) return { url: urls[i], data: r };
    }
  }
  return null;
}

function srcGenius(title, artist) {
  var a = artist.replace(/\s*(feat\.?|ft\.?|featuring)\s+.*$/i, "");
  var url = "https://genius.com/" + slug(a) + "-" + slug(title) + "-lyrics";
  var page = httpGet(url);
  if (!page) return null;
  var r = parseGeneric(page);
  return r ? { url: url, data: r } : null;
}

// ---------- alignment (DP, ported from singers-v8.sh align()) ----------

function levRatio(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  var la = a.length, lb = b.length;
  if (Math.abs(la - lb) > Math.max(la, lb) * 0.6) return 0;
  var prev = [], cur = [], i, j;
  for (j = 0; j <= lb; j++) prev[j] = j;
  for (i = 1; i <= la; i++) {
    cur[0] = i;
    for (j = 1; j <= lb; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1,
        prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1));
    }
    var tmp = prev; prev = cur; cur = tmp;
  }
  return 1 - prev[lb] / Math.max(la, lb);
}

function sim(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  var r = levRatio(a, b);
  if (a.indexOf(b) !== -1 || b.indexOf(a) !== -1) r = Math.max(r, 0.85);
  return r;
}

function align(timed, columns) {
  var hangul = function (s) { return /[\uac00-\ud7a3]/.test(s); };
  var timedHangul = timed.filter(function (t) { return hangul(t.text); }).length;
  var col;
  var colHangul = function (c) { return c.filter(function (x) { return hangul(x[1]); }).length; };
  if (timedHangul > timed.length / 3 && columns.some(function (c) { return colHangul(c) > 0; })) {
    col = columns.reduce(function (best, c) {
      var score = colHangul(c) * 100 + new Set(c.map(function (x) { return x[0]; })).size;
      return score > best.score ? { c: c, score: score } : best;
    }, { c: columns[0], score: -1 }).c;
  } else if (columns.length > 1) {
    var Tset = timed.map(function (t) { return norm(t.text); });
    col = columns.reduce(function (best, c) {
      var S = c.map(function (x) { return norm(x[1]); });
      var overlap = Tset.reduce(function (sum, a) {
        return sum + S.reduce(function (mx, b) { return Math.max(mx, levRatio(a, b)); }, 0);
      }, 0);
      return overlap > best.score ? { c: c, score: overlap } : best;
    }, { c: columns[0], score: -1 }).c;
  } else col = columns[0];

  var T = timed.map(function (t) { return norm(t.text); });
  var S = col.map(function (x) { return norm(x[1]); });
  var n = T.length, m = S.length, NEG = -1e9, i, j, k;
  var dp = [], choice = [];
  for (i = 0; i <= n; i++) { dp.push(new Array(m + 1).fill(NEG)); choice.push(new Array(m + 1).fill(null)); }
  dp[0][0] = 0;
  for (i = 0; i <= n; i++) for (j = 0; j <= m; j++) {
    if (dp[i][j] === NEG) continue;
    if (j < m && dp[i][j] - 0.15 > dp[i][j + 1]) { dp[i][j + 1] = dp[i][j] - 0.15; choice[i][j + 1] = [i, j, 0]; }
    if (i < n && dp[i][j] - 0.4 > dp[i + 1][j]) { dp[i + 1][j] = dp[i][j] - 0.4; choice[i + 1][j] = [i, j, -1]; }
    if (i < n) {
      for (k = 1; k <= 3 && j + k <= m; k++) {
        var s = sim(T[i], S.slice(j, j + k).join(""));
        var val = dp[i][j] + (2 * s - 0.55) - 0.08 * (k - 1);
        if (val > dp[i + 1][j + k]) { dp[i + 1][j + k] = val; choice[i + 1][j + k] = [i, j, k]; }
      }
      for (var tc = 2; tc <= 3 && i + tc <= n && j < m; tc++) {
        var s2 = sim(T.slice(i, i + tc).join(""), S[j]);
        var val2 = dp[i][j] + tc * (2 * s2 - 0.55) - 0.08;
        if (val2 > dp[i + tc][j + 1]) { dp[i + tc][j + 1] = val2; choice[i + tc][j + 1] = [i, j, -10 - tc]; }
      }
    }
  }
  var jEnd = 0;
  for (j = 0; j <= m; j++) if (dp[n][j] > dp[n][jEnd]) jEnd = j;
  var assign = new Array(n).fill(null), scores = new Array(n).fill(0);
  i = n; j = jEnd;
  while ((i !== 0 || j !== 0) && choice[i][j]) {
    var pi = choice[i][j][0], pj = choice[i][j][1], kk = choice[i][j][2];
    if (kk > 0) {
      var names = [];
      col.slice(pj, pj + kk).forEach(function (x) {
        x[0].split(" / ").forEach(function (p) { if (names.indexOf(p) === -1) names.push(p); });
      });
      assign[pi] = names.join(" / ");
      scores[pi] = sim(T[pi], S.slice(pj, pj + kk).join(""));
    } else if (kk <= -10) {
      var tcount = -10 - kk;
      for (var t = pi; t < pi + tcount; t++) {
        assign[t] = col[pj][0];
        scores[t] = sim(T.slice(pi, pi + tcount).join(""), S[pj]);
      }
    }
    i = pi; j = pj;
  }
  var matched = scores.filter(function (s) { return s >= 0.45; }).length;
  for (i = 0; i < n; i++) if (scores[i] < 0.45) assign[i] = null;
  for (i = 1; i < n; i++) if (!assign[i] && assign[i - 1]) assign[i] = assign[i - 1];
  return { assign: assign, matched: matched };
}

// ---------- TTML sidecar ----------

function buildTtml(timed, assign) {
  var ps = [], prev = null, romanTexts = [];
  timed.forEach(function (line, idx) {
    var name = assign ? assign[idx] : null;
    if (name && (state.everyLine || name !== prev)) {
      ps.push('<p begin="' + fmtTime(Math.max(0, line.beginMs - 50)) + '" end="' +
        fmtTime(line.endMs) + '" ttm:agent="v1"><span tts:fontSize="60%">' +
        esc(name) + "</span></p>");
    }
    if (name) prev = name;
    ps.push('<p begin="' + fmtTime(line.beginMs) + '" end="' + fmtTime(line.endMs) +
      '" itunes:key="L' + (idx + 1) + '" ttm:agent="v1">' + line.inner + "</p>");
    if (state.includeRoman && line.roman) {
      romanTexts.push('<itunes:text for="L' + (idx + 1) + '">' + esc(line.roman) + "</itunes:text>");
    }
  });
  var translit = romanTexts.length
    ? '<itunes:transliterations><itunes:transliteration xml:lang="ko-Latn">' +
      romanTexts.join("") + "</itunes:transliteration></itunes:transliterations>" : "";
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" ' +
    'xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:tts="http://www.w3.org/ns/ttml#styling" ' +
    'itunes:timing="Word"><head><metadata>' +
    '<ttm:agent type="person" xml:id="v1" />' +
    '<iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal" leadingSilence="0.200">' +
    translit + "</iTunesMetadata></metadata></head><body><div>" +
    ps.join("") + "</div></body></tt>\n";
}


function getAssign(timed, title, artist) {
  var chain = [["colorcodedlyrics", srcCcl], ["anri-knrb", srcAnri],
               ["kgasa", srcKgasa], ["genius", srcGenius]];
  for (var i = 0; i < chain.length; i++) {
    var res = null;
    try { res = chain[i][1](title, artist); } catch (e) { log.warn("[SingerNames] " + chain[i][0] + ": " + String(e)); }
    if (!res) continue;
    var a = align(timed, res.data.columns);
    log.info("[SingerNames] " + chain[i][0] + " matched " + a.matched + "/" + timed.length);
    if (a.matched >= Math.max(3, Math.floor(timed.length / 4))) return a.assign;
  }
  return null;
}

function tagMs(ms) {
  var m = Math.floor(ms / 60000), sec = (ms % 60000) / 1000;
  return "<" + (m < 10 ? "0" : "") + m + ":" + (sec < 10 ? "0" : "") + sec.toFixed(3) + ">";
}

// Lyrics-provider route: Mornye embeds these and writes the .lrc sidecar.
// Singer name rides as a [bg:] line (small, disappears with the line).
function fetchLyrics(trackName, artistName, albumName, durationSec) {
  try {
    if (!trackName || !artistName) return null;
    var timed = fetchTimed(trackName, artistName);
    if (!timed) return null;
    var assign = getAssign(timed, trackName, artistName);
    if (!assign) return null;
    var lines = [], prev = null;
    timed.forEach(function (line, idx) {
      var words;
      if (line.tokens && line.tokens.length) {
        words = "v1:";
        line.tokens.forEach(function (t, ti) {
          if (t.begin >= 0) words += tagMs(t.begin);
          words += t.text;
          var te = t.end >= 0 ? t.end :
            (ti + 1 < line.tokens.length ? line.tokens[ti + 1].begin : line.endMs);
          if (te >= 0) words += tagMs(te);
        });
      } else {
        words = "v1:" + tagMs(line.beginMs) + line.text + tagMs(line.endMs);
      }
      if (line.bgTokens && line.bgTokens.length) {
        var bt = line.bgTokens.slice();
        bt[0] = { begin: bt[0].begin, end: bt[0].end, text: bt[0].text.replace(/^\s*\(/, "") };
        bt[bt.length-1] = { begin: bt[bt.length-1].begin, end: bt[bt.length-1].end,
                            text: bt[bt.length-1].text.replace(/\)\s*$/, "") };
        var bgWords = "";
        bt.forEach(function (t, ti) {
          if (t.begin >= 0) bgWords += tagMs(t.begin);
          bgWords += t.text;
          var te = t.end >= 0 ? t.end : (ti + 1 < bt.length ? bt[ti+1].begin : line.endMs);
          if (te >= 0) bgWords += tagMs(te);
        });
        var firstTag = bt[0].begin >= 0 ? tagMs(bt[0].begin) : tagMs(line.beginMs);
        var lastEnd = bt[bt.length-1].end >= 0 ? bt[bt.length-1].end : line.endMs;
        words += "\n[bg:" + firstTag + bgWords + tagMs(lastEnd) + "]";
      }
      var name = assign[idx];
      if (name && (state.everyLine || name !== prev)) {
        words += "\n[bg:" + tagMs(line.beginMs) + tagMs(line.beginMs) + name +
                 tagMs(line.endMs) + tagMs(line.endMs) + "]";
      }
      if (name) prev = name;
      var out = { startTimeMs: line.beginMs, words: words, endTimeMs: line.endMs };
      if (state.includeRoman && line.roman) out.romanization = line.roman;
      lines.push(out);
    });
    return { lines: lines, syncType: "LINE_SYNCED", instrumental: false,
             plainLyrics: timed.map(function (l) { return l.text; }).join("\n"),
             provider: "Singer Names" };
  } catch (e) { log.warn("[SingerNames] fetchLyrics: " + String(e)); return null; }
}

// ---------- post-processing ----------

function processTrack(filePath, metadata) {
  var title = (metadata && (metadata.title || metadata.track_name)) || "";
  var artist = (metadata && (metadata.artist || metadata.artist_name)) || "";
  if (!filePath || !title || !artist) return { success: true, new_file_path: filePath || "" };

  var timed = fetchTimed(title, artist);
  if (!timed) {
    log.info("[SingerNames] no timed lyrics for " + artist + " - " + title + ", skipping");
    return { success: true, new_file_path: filePath };
  }

  var assign = getAssign(timed, title, artist);
  if (!assign) log.info("[SingerNames] no singer source matched, writing plain sidecar");

  var sidecar = filePath.replace(/\.[^.\/]+$/, "") + ".ttml";
  try {
    file.write(sidecar, buildTtml(timed, assign));
    log.info("[SingerNames] wrote " + sidecar);
    try { file.write("singer-names-debug.txt", "WROTE " + sidecar); } catch (e2) {}
  } catch (e) {
    try { file.write("singer-names-debug.txt", "WRITE FAILED " + sidecar + " :: " + String(e)); } catch (e2) {}
    // SAF downloads hand us a temp path; the sidecar cannot be published
    // next to the real file. Never fail the download over it.
    log.warn("[SingerNames] sidecar write failed: " + String(e));
  }
  return { success: true, new_file_path: filePath };
}

function postProcess(filePath, metadata, hookId) {
  try { return processTrack(filePath, metadata); }
  catch (e) { log.warn("[SingerNames] " + String(e)); return { success: true, new_file_path: filePath || "" }; }
}

function postProcessV2(input, metadata, hookId) {
  var filePath = (input && input.path) || "";
  try { file.write("singer-names-debug.txt", JSON.stringify({input:input,metadata:metadata,hookId:hookId})); } catch (e) {}
  try { return processTrack(filePath, metadata); }
  catch (e) { log.warn("[SingerNames] " + String(e)); return { success: true, new_file_path: filePath }; }
}

registerExtension({
  initialize: initialize,
  cleanup: cleanup,
  fetchLyrics: fetchLyrics,
  postProcess: postProcess,
  postProcessV2: postProcessV2
});

log.info("Singer Names Extension loaded!");
