const cheerio = require("cheerio-without-node-native");

function loadScraper(code) {
  const mod = { exports: {} };
  const fakeRequire = (name) => {
    if (name === "cheerio-without-node-native" || name === "cheerio") return cheerio;
    throw new Error("Module not allowed: " + name);
  };
  const fn = new Function("module", "exports", "require", "fetch", "console", code);
  fn(mod, mod.exports, fakeRequire, fetch, console);
  return mod.exports;
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))
  ]);
}

async function getScrapers(body, query) {
  if (body.scrapers && body.scrapers.length) return body.scrapers;
  const manifestUrl = body.manifest || query.manifest;
  if (!manifestUrl) return [];
  const res = await fetch(manifestUrl);
  const data = await res.json();
  const list = Array.isArray(data) ? data : (data.scrapers || data.sources || []);
  const base = manifestUrl.slice(0, manifestUrl.lastIndexOf("/") + 1);
  return list
    .filter(s => s.enabled !== false)
    .map(s => {
      let url = s.url || s.filename || s.file || s.path || "";
      if (url && !url.startsWith("http")) url = base + url.replace(/^\.\//, "");
      return { name: s.name || s.id || "Zone", url };
    })
    .filter(s => s.url.endsWith(".js"));
}

async function runScraper(scraper, tmdbId, mediaType, season, episode) {
  const res = await fetch(scraper.url);
  if (!res.ok) throw new Error("fetch " + res.status);
  const api = loadScraper(await res.text());
  const getStreams = api.getStreams || (api.default && api.default.getStreams);
  if (!getStreams) throw new Error("no getStreams");
  const list = await withTimeout(
    Promise.resolve(getStreams(tmdbId, mediaType, season, episode)),
    25000
  );
  return (list || []).filter(s => s && s.url).map(s => {
    const out = {
      name: s.name || scraper.name || "Zone",
      title: [s.title, s.quality].filter(Boolean).join(" "),
      url: s.url
    };
    if (s.headers && Object.keys(s.headers).length) {
      out.behaviorHints = { notWebReady: true, proxyHeaders: { request: s.headers } };
    }
    return out;
  });
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  if (req.method === "OPTIONS") return res.status(200).end();
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const q = req.query || {};
    const tmdbId = body.tmdbId || q.tmdbId;
    const mediaType = body.mediaType || q.type || "movie";
    const season = body.season ?? (q.season ? Number(q.season) : null);
    const episode = body.episode ?? (q.episode ? Number(q.episode) : null);
    const scrapers = await getScrapers(body, q);
    const results = await Promise.allSettled(
      scrapers.map(s => runScraper(s, tmdbId, mediaType, season, episode))
    );
    const streams = results.flatMap(r => r.status === "fulfilled" ? r.value : []);
    const out = { streams };
    if (q.debug) {
      out.debug = results.map((r, i) => ({
        name: scrapers[i].name,
        ok: r.status === "fulfilled",
        count: r.status === "fulfilled" ? r.value.length : 0,
        error: r.status === "rejected" ? String(r.reason && r.reason.message || r.reason) : null
      }));
    }
    return res.status(200).json(out);
  } catch (e) {
    return res.status(200).json({ streams: [], error: String(e && e.message || e) });
  }
};

module.exports.config = { maxDuration: 60 };
