#!/usr/bin/env node
// Builds the static data files used by the app (public/data/tree.json, details.json, land.json).
//
// Sources
//   - Glottolog CLDF (tree, names, ISO codes, macroareas, endangerment)
//   - WALS CLDF (WALS codes, genus, subfamily; joined by Glottocode)
//   - Wikidata SPARQL (L1 speaker counts, English labels, enwiki titles)
//   - English Wikipedia infoboxes (speaker-count fallback when Wikidata has none)
//   - Natural Earth 1:110m land outlines (the map view's coastline)
//
// Downloads are cached in .cache/ ; pass --refresh to re-download everything.
// Pass --no-wikipedia to skip the (slow) infobox fallback.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSpeakers, infoboxField } from './speakers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(ROOT, '.cache');
const OUT = path.join(ROOT, 'public', 'data');
const REFRESH = process.argv.includes('--refresh');
const NO_WP = process.argv.includes('--no-wikipedia');
const UA = 'language-tree-data-build/1.0 (static site build; https://github.com/)';

const SRC = {
  glottoLanguages: 'https://raw.githubusercontent.com/glottolog/glottolog-cldf/master/cldf/languages.csv',
  glottoValues: 'https://raw.githubusercontent.com/glottolog/glottolog-cldf/master/cldf/values.csv',
  walsLanguages: 'https://raw.githubusercontent.com/cldf-datasets/wals/master/cldf/languages.csv',
  glottoCommit: 'https://api.github.com/repos/glottolog/glottolog-cldf/commits/master',
  wikidata: 'https://query.wikidata.org/sparql',
  wikipedia: 'https://en.wikipedia.org/w/api.php',
  // Natural Earth 1:110m land (public domain), as TopoJSON from the world-atlas package
  land: 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/land-110m.json',
};

fs.mkdirSync(CACHE, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[data]', ...a);

async function fetchText(url, opts = {}, tries = 4) {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.text();
    } catch (e) {
      if (i >= tries - 1) throw e;
      const wait = 2000 * 2 ** i;
      log(`retry ${i + 1} after ${wait}ms: ${e.message}`);
      await sleep(wait);
    }
  }
}

async function cached(name, producer) {
  const file = path.join(CACHE, name);
  if (!REFRESH && fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  const text = await producer();
  fs.writeFileSync(file, text);
  return text;
}

// RFC 4180 CSV parser -> array of objects
function parseCSV(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const head = rows.shift();
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

// ---------------------------------------------------------------- download
log('downloading Glottolog CLDF …');
const glottoLangs = parseCSV(await cached('glotto_languages.csv', () => fetchText(SRC.glottoLanguages)));
const glottoValues = parseCSV(await cached('glotto_values.csv', () => fetchText(SRC.glottoValues)));
let glottoSha = '';
try {
  glottoSha = JSON.parse(await cached('glotto_commit.json', () => fetchText(SRC.glottoCommit))).sha || '';
} catch { /* optional */ }
log('downloading WALS CLDF …');
const walsLangs = parseCSV(await cached('wals_languages.csv', () => fetchText(SRC.walsLanguages)));

log('querying Wikidata …');
const SPARQL = `
SELECT ?item ?glotto ?itemLabel ?speakers ?date ?part ?rank ?article WHERE {
  ?item wdt:P1394 ?glotto .
  OPTIONAL {
    ?item p:P1098 ?st . ?st ps:P1098 ?speakers ; wikibase:rank ?rank .
    OPTIONAL { ?st pq:P585 ?date }
    OPTIONAL { ?st pq:P518 ?part }
  }
  OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }
  OPTIONAL { ?item rdfs:label ?itemLabel FILTER(LANG(?itemLabel) = "en") }
}`;
const wdRows = parseCSV(await cached('wikidata.csv', () =>
  fetchText(`${SRC.wikidata}?query=${encodeURIComponent(SPARQL)}`, { headers: { Accept: 'text/csv' } })));

// ---------------------------------------------------------------- glottolog
const L1 = 'http://www.wikidata.org/entity/Q36870';
const L2 = 'http://www.wikidata.org/entity/Q125421';

const byId = new Map(); // glottocode -> record
for (const r of glottoLangs) {
  byId.set(r.ID, {
    // multi-area families ("Africa;Eurasia;…") get the majority area of their languages later
    id: r.ID, name: r.Name, level: r.Level, iso: r.ISO639P3code,
    area: r.Macroarea.includes(';') ? (r.Level === 'language' ? r.Macroarea.split(';')[0] : '') : r.Macroarea,
    lat: r.Latitude ? +(+r.Latitude).toFixed(3) : null,
    lon: r.Longitude ? +(+r.Longitude).toFixed(3) : null,
    path: [], category: '', aes: 0,
  });
}
for (const v of glottoValues) {
  const rec = byId.get(v.Language_ID);
  if (!rec) continue;
  if (v.Parameter_ID === 'classification') rec.path = v.Value ? v.Value.split('/') : [];
  else if (v.Parameter_ID === 'category') rec.category = v.Value;
  else if (v.Parameter_ID === 'aes') rec.aes = +v.Value || 0;
}

// Wikidata: one record per glottocode
const wd = new Map();
for (const r of wdRows) {
  let e = wd.get(r.glotto);
  if (!e) {
    e = { qid: r.item.split('/').pop(), label: r.itemLabel, wiki: '', st: [] };
    wd.set(r.glotto, e);
  }
  if (r.article && !e.wiki) e.wiki = decodeURIComponent(r.article.split('/wiki/')[1] || '');
  if (r.speakers && !r.rank.endsWith('DeprecatedRank')) {
    e.st.push({
      n: Math.round(+r.speakers), year: r.date ? +r.date.slice(0, 4) : 0,
      pref: r.rank.endsWith('PreferredRank'), part: r.part,
    });
  }
}
function pickSpeakers(st, wantL2) {
  const c = st.filter((s) => (wantL2 ? s.part === L2 : !s.part || s.part === L1) && s.n > 0);
  if (!c.length) return null;
  // prefer explicit L1 qualifier, then preferred rank, then most recent, then largest
  c.sort((a, b) => (b.part === L1) - (a.part === L1) || b.pref - a.pref || b.year - a.year || b.n - a.n);
  return c[0];
}

// WALS by glottocode
const walsBy = new Map();
for (const w of walsLangs) if (w.Glottocode && !walsBy.has(w.Glottocode)) walsBy.set(w.Glottocode, w);

// ---------------------------------------------------------------- Wikipedia fallback
async function wikipediaSpeakers(titles) {
  const file = path.join(CACHE, 'wikipedia_speakers.json');
  const store = !REFRESH && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  // entries are { s: raw speakers field | null, r: true if the title redirected elsewhere }
  const todo = titles.filter((t) => !store[t] || typeof store[t] !== 'object');
  log(`Wikipedia infoboxes: ${titles.length} titles, ${todo.length} to fetch`);
  for (let i = 0; i < todo.length; i += 50) {
    const batch = todo.slice(i, i + 50);
    const params = new URLSearchParams({
      action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', format: 'json',
      formatversion: '2', redirects: '1', titles: batch.join('|'),
    });
    let data;
    try {
      data = JSON.parse(await fetchText(`${SRC.wikipedia}?${params}`));
    } catch (e) {
      log('wikipedia batch failed, skipping:', e.message);
      continue;
    }
    const normalized = new Map((data.query?.normalized || []).map((x) => [x.from, x.to]));
    const redirects = new Map((data.query?.redirects || []).map((x) => [x.from, x.to]));
    const pages = new Map();
    for (const p of data.query?.pages || []) {
      const text = p.revisions?.[0]?.slots?.main?.content || '';
      const ib = text.search(/\{\{\s*Infobox language/i);
      const box = ib >= 0 ? text.slice(ib, ib + 12000) : '';
      const raw = box ? infoboxField(box, 'speakers') : '';
      pages.set(p.title, raw ? raw.slice(0, 400) : null);
    }
    for (const t of batch) {
      const n1 = normalized.get(t) || t;
      const final = redirects.get(n1) || n1;
      store[t] = { s: pages.get(final) ?? null, r: final !== n1 };
    }
    if ((i / 50) % 10 === 0) {
      log(`  … ${i + batch.length}/${todo.length}`);
      fs.writeFileSync(file, JSON.stringify(store));
    }
    await sleep(250);
  }
  fs.writeFileSync(file, JSON.stringify(store));
  return store;
}

// ---------------------------------------------------------------- tree
const BOOKKEEPING = 'book1242';
const PSEUDO = new Set(['uncl1493', 'sign1238', 'arti1236', 'pidg1258', 'mixe1287', 'spee1234', 'unat1236']);
const AREAS = ['Africa', 'Eurasia', 'Papunesia', 'Australia', 'North America', 'South America', ''];

const nodes = new Map(); // id -> node
const root = { id: '_root', name: 'World languages', kind: 0, children: [], area: '' };
const isolates = { id: '_isolates', name: 'Language isolates', kind: 0, children: [], area: '', group: true };
nodes.set(root.id, root);
nodes.set(isolates.id, isolates);

for (const rec of byId.values()) {
  if (rec.level !== 'family' && rec.level !== 'language') continue;
  if (rec.id === BOOKKEEPING || rec.path[0] === BOOKKEEPING) continue;
  nodes.set(rec.id, { ...rec, children: [] });
}
for (const n of nodes.values()) {
  if (n.kind === 0) continue;
  const parentId = n.path.length ? n.path[n.path.length - 1] : null;
  let parent;
  if (parentId) parent = nodes.get(parentId);
  else parent = n.level === 'language' ? isolates : root;
  if (!parent) { log('orphan', n.id, parentId); continue; }
  n.kind = n.level === 'language' ? 3 : n.path.length ? 2 : 1;
  parent.children.push(n);
}
root.children.push(isolates);

// speakers on languages
const wpTitles = [];
for (const n of nodes.values()) {
  if (n.kind !== 3) continue;
  const w = wd.get(n.id);
  n.qid = w?.qid || '';
  n.wiki = w?.wiki || '';
  n.label = w?.label || '';
  const s = w ? pickSpeakers(w.st, false) : null;
  const s2 = w ? pickSpeakers(w.st, true) : null;
  if (s) { n.spk = s.n; n.spkYear = s.year; n.spkSrc = 'wd'; }
  if (s2) { n.l2 = s2.n; }
  if (!s && n.wiki) wpTitles.push(n.wiki);
}
for (const n of nodes.values()) {
  if (n.kind === 3 || n.kind === 0) continue;
  const w = wd.get(n.id);
  if (w) { n.qid = w.qid; n.wiki = w.wiki; n.label = w.label; }
}
if (!NO_WP && wpTitles.length) {
  const store = await wikipediaSpeakers(wpTitles);
  let hit = 0;
  // An article shared by several Glottolog languages, or reached via a redirect, describes a
  // broader or different entity; its count would be double-counted or wrong, so skip it.
  const uses = new Map();
  for (const n of nodes.values()) if (n.kind === 3 && n.wiki) uses.set(n.wiki, (uses.get(n.wiki) || 0) + 1);
  for (const n of nodes.values()) {
    if (n.kind !== 3 || n.spkSrc || !n.wiki) continue;
    const e = store[n.wiki];
    if (!e || e.r || uses.get(n.wiki) > 1) continue;
    const p = parseSpeakers(e.s);
    if (p && p.n > 0) { n.spk = p.n; n.spkYear = p.year; n.spkSrc = 'wp'; hit++; }
  }
  log(`Wikipedia infobox speaker counts: ${hit}`);
}

// aggregate + order
function aggregate(n) {
  if (n.kind === 3) {
    n.nLang = 1; n.spkTot = n.spk || 0; n.spkKnown = n.spk ? 1 : 0;
    // dialect-free leaves; languages with daughter languages are rare but exist
  } else { n.nLang = 0; n.spkTot = 0; n.spkKnown = 0; }
  for (const c of n.children) {
    aggregate(c);
    n.nLang += c.nLang; n.spkTot += c.spkTot; n.spkKnown += c.spkKnown;
  }
  // majority macroarea of a group = area of most languages
  if (n.kind !== 3 && n.children.length) {
    const cnt = {};
    for (const c of n.children) cnt[c.area || ''] = (cnt[c.area || ''] || 0) + c.nLang;
    if (!n.area) n.area = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0][0];
  }
}
aggregate(root);
// drop empty families (all members were dialect-only or bookkeeping)
function prune(n) {
  n.children = n.children.filter((c) => c.nLang > 0);
  n.children.forEach(prune);
}
prune(root);

const areaIdx = (a) => { const i = AREAS.indexOf(a || ''); return i < 0 ? AREAS.length - 1 : i; };
function sortChildren(n, top) {
  if (top) {
    n.children.sort((a, b) => {
      const ga = a.group ? 2 : PSEUDO.has(a.id) ? 3 : 1, gb = b.group ? 2 : PSEUDO.has(b.id) ? 3 : 1;
      return ga - gb || areaIdx(a.area) - areaIdx(b.area) || b.nLang - a.nLang || a.name.localeCompare(b.name);
    });
  } else if (n.group) {
    n.children.sort((a, b) => areaIdx(a.area) - areaIdx(b.area) || b.spkTot - a.spkTot || a.name.localeCompare(b.name));
  } else {
    n.children.sort((a, b) => b.nLang - a.nLang || b.spkTot - a.spkTot || a.name.localeCompare(b.name));
  }
  for (const c of n.children) sortChildren(c, false);
}
sortChildren(root, true);

// preorder flatten
const order = [];
(function walk(n, parent) {
  n.idx = order.length; n.parentIdx = parent;
  order.push(n);
  for (const c of n.children) walk(c, n.idx);
})(root, -1);

const norm = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const tree = {
  meta: {
    generated: new Date().toISOString(),
    glottologCommit: glottoSha,
    counts: {
      nodes: order.length,
      languages: root.nLang,
      families: root.children.filter((c) => !c.group && !PSEUDO.has(c.id)).length,
      isolates: isolates.children.length,
      withSpeakers: root.spkKnown,
    },
    areas: AREAS,
    sources: {
      glottolog: 'https://glottolog.org (CLDF: github.com/glottolog/glottolog-cldf), CC BY 4.0',
      wals: 'https://wals.info (CLDF: github.com/cldf-datasets/wals), CC BY 4.0',
      wikidata: 'https://www.wikidata.org, CC0',
      wikipedia: 'https://en.wikipedia.org, CC BY-SA 4.0',
      naturalEarth: 'https://www.naturalearthdata.com (1:110m land, via the world-atlas package), public domain',
    },
  },
  id: order.map((n) => n.id),
  name: order.map((n) => n.name),
  parent: order.map((n) => n.parentIdx),
  // 0 group/root, 1 family, 2 subgroup, 3 language
  kind: order.map((n) => n.kind),
  nLang: order.map((n) => n.nLang),
  spk: order.map((n) => n.spkTot),
  spkKnown: order.map((n) => n.spkKnown),
  aes: order.map((n) => n.aes || 0),
  area: order.map((n) => areaIdx(n.area)),
  // 1 = pseudo-family (sign languages, pidgins, …), 2 = isolates group
  flag: order.map((n) => (n.group ? 2 : PSEUDO.has(n.id) ? 1 : 0)),
  iso: order.map((n) => n.iso || ''),
  // alternative search names: Wikidata English label when it differs from the Glottolog name
  alt: order.map((n) => (n.label && norm(n.label) !== norm(n.name) ? n.label : '')),
  // language locations in tenths of a degree (null when unknown), for the map view
  lat: order.map((n) => (n.kind === 3 && n.lat != null ? Math.round(n.lat * 10) : null)),
  lon: order.map((n) => (n.kind === 3 && n.lon != null ? Math.round(n.lon * 10) : null)),
};

const details = {
  qid: order.map((n) => n.qid || ''),
  wiki: order.map((n) => n.wiki || ''),
  lat: order.map((n) => n.lat ?? null),
  lon: order.map((n) => n.lon ?? null),
  spkYear: order.map((n) => n.spkYear || 0),
  spkSrc: order.map((n) => n.spkSrc || ''),
  l2: order.map((n) => n.l2 || 0),
  category: order.map((n) => n.category || ''),
  wals: Object.fromEntries(order.filter((n) => walsBy.has(n.id)).map((n) => {
    const w = walsBy.get(n.id);
    return [n.idx, [w.ID, w.Genus, w.Subfamily, w.Family]];
  })),
};

// ---------------------------------------------------------------- land outline
/**
 * Decode the TopoJSON land object into rings of [lon, lat, lon, lat, …] (0.1° precision),
 * dropping Antarctica (no languages, and it would wrap around the whole map).
 */
function landRings(topo) {
  const [sx, sy] = topo.transform.scale, [tx, ty] = topo.transform.translate;
  const arcs = topo.arcs.map((arc) => {
    let x = 0, y = 0;
    return arc.map(([dx, dy]) => { x += dx; y += dy; return [x * sx + tx, y * sy + ty]; });
  });
  const ring = (idx) => {
    const pts = [];
    for (const a of idx) {
      const arc = a < 0 ? arcs[~a].slice().reverse() : arcs[a];
      pts.push(...(pts.length ? arc.slice(1) : arc));
    }
    return pts;
  };
  const geoms = topo.objects.land.type === 'GeometryCollection' ? topo.objects.land.geometries : [topo.objects.land];
  const out = [];
  for (const g of geoms) {
    const polys = g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : [];
    for (const poly of polys) for (const r of poly) {
      const pts = ring(r);
      if (pts.every(([, lat]) => lat < -60)) continue;
      const flat = [];
      let px = NaN, py = NaN;
      for (const [lon, lat] of pts) {
        const x = Math.round(lon * 10) / 10, y = Math.round(lat * 10) / 10;
        if (x === px && y === py) continue;
        flat.push(x, y);
        px = x; py = y;
      }
      if (flat.length >= 6) out.push(flat);
    }
  }
  return out;
}
let land = null;
try {
  land = landRings(JSON.parse(await cached('land-110m.json', () => fetchText(SRC.land))));
} catch (e) {
  log('land outline unavailable, keeping the committed one:', e.message);
}

fs.writeFileSync(path.join(OUT, 'tree.json'), JSON.stringify(tree));
fs.writeFileSync(path.join(OUT, 'details.json'), JSON.stringify(details));
if (land) fs.writeFileSync(path.join(OUT, 'land.json'), JSON.stringify(land));
log('wrote', path.relative(ROOT, OUT), JSON.stringify(tree.meta.counts));
if (land) log(`  land.json: ${land.length} rings, ${(fs.statSync(path.join(OUT, 'land.json')).size / 1024).toFixed(0)} KB`);
for (const f of ['tree.json', 'details.json']) {
  log(`  ${f}: ${(fs.statSync(path.join(OUT, f)).size / 1024).toFixed(0)} KB`);
}
