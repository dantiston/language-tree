import type { Tree } from './tree';

// same values as FLAG_PSEUDO / FLAG_ISOLATES in tree.ts (kept import-free so Node can run the unit tests)
const FLAG_PSEUDO = 1;
const FLAG_ISOLATES = 2;

// Three views:
//
//  grove – every top-level family is its own tree standing on the ground; families are
//          grouped into one terrace per macroarea, biggest trees in the middle. A tree's
//          languages form its crown: a fan of branches inside an upward cone, so subtrees
//          never cross. Collapsed families are saplings sized by their canopy.
//  wheel – the classic radial dendrogram around a common root (can be rotated).
//  map   – pure geography, no tree: every language is a dot at its Glottolog location on
//          an Equal Earth map (dot area ∝ speakers, drawn by the renderer). Languages without
//          coordinates are lined up below the map. Groups are invisible "ghosts" placed at the
//          centre of their languages, so search, selection and camera fits still work.
//
// All sizes are in world units (the canvas zooms the whole scene like a picture).
//
// "Plants" are the nodes that stand on the ground as their own tree: children of a
// "ghost" node (the root in the grove), which is not drawn.

export type LayoutMode = 'grove' | 'wheel' | 'map';
export const LAYOUT_MODES: LayoutMode[] = ['grove', 'map', 'wheel'];

/**
 * What branch thickness encodes. The closed canopy then shows the other quantity, so both
 * stay visible: thick = many speakers & bushy = many languages, or the other way round.
 */
export type WidthBy = 'speakers' | 'languages';

// ------------------------------------------------------------------ visual sizes (world units)
export const MAX_SPEAKERS_REF = 3.4e9; // ≈ Indo-European
/** branch / trunk thickness by languages: pipe model, cross-section ∝ number of languages */
export const branchWidth = (nLang: number) => 0.6 + 1.3 * Math.sqrt(nLang);
/**
 * branch / trunk thickness by speakers: cross-section ∝ L1 speakers (Leonardo's rule – at
 * every fork the parent's cross-section is the sum of its children's). Indo-European's trunk
 * is as thick as Atlantic-Congo's is by languages; a 1 M language's twig is about 1 unit.
 */
const SPK_W = 48.6 / Math.sqrt(3.34e9);
export const speakerWidth = (spk: number) => 0.5 + SPK_W * Math.sqrt(Math.max(0, spk));
/** thickness of node i's branch (or trunk) */
export const nodeWidth = (t: Tree, i: number, w: WidthBy) => (w === 'speakers' ? speakerWidth(t.spk[i]) : branchWidth(t.nLang[i]));
/** leaf (or foliage puff) radius: area ∝ L1 speakers */
export const leafRadius = (spk: number) => 2.3 + 40 * Math.sqrt(Math.max(0, spk) / MAX_SPEAKERS_REF);
/** canopy area per language when canopies count languages only */
const LEAF_AREA_R = 2.5;
/**
 * Canopy radius of every node: the foliage of all its languages gathered into one crown.
 *  - thickness by speakers → canopy by languages: area ∝ number of languages
 *  - thickness by languages → area = Σ leaf areas (each leaf sized by its speakers), so
 *    diverse or populous branches are big
 */
const canopyCache = new WeakMap<Tree, Partial<Record<WidthBy, Float64Array>>>();
export function canopyRadii(t: Tree, w: WidthBy): Float64Array {
  let byMode = canopyCache.get(t);
  if (!byMode) canopyCache.set(t, (byMode = {}));
  let c = byMode[w];
  if (c) return c;
  const sum = new Float64Array(t.n);
  for (let i = t.n - 1; i >= 0; i--) {
    if (t.kind[i] === 3) sum[i] += w === 'speakers' ? LEAF_AREA_R ** 2 : leafRadius(t.spk[i]) ** 2;
    if (i > 0) sum[t.parent[i]] += sum[i];
  }
  c = byMode[w] = sum.map((s) => 1.15 * Math.sqrt(s));
  return c;
}
/** trunk height of a closed family: in proportion to its canopy, like a real tree */
export const saplingHeight = (canopy: number) => 8 + 1.05 * canopy;
/** radius of what is drawn at a tip: a leaf for a language, a canopy for a closed branch */
export const tipRadius = (t: Tree, i: number, w: WidthBy) => (t.kind[i] === 3 ? leafRadius(t.spk[i]) : canopyRadii(t, w)[i]);

export interface Row {
  index: number;
  label: string;
  /** ground baseline (before the wave) */
  y: number;
  x0: number;
  x1: number;
}

export interface Layout {
  mode: LayoutMode;
  widthBy: WidthBy;
  /** visible node indices, preorder */
  visible: Int32Array;
  isVisible: Uint8Array;
  /** 1 if visible and drawn as a tip (a language, or a collapsed group) */
  isTip: Uint8Array;
  /** 1 for visible structural nodes that are not drawn (the grove's root, every group on the map) */
  ghost: Uint8Array;
  /** 1 for nodes that stand on the ground as their own tree (children of a ghost) */
  plant: Uint8Array;
  /** world position */
  x: Float64Array;
  y: Float64Array;
  /** growth direction at the node (radians), used for branch tangents, leaves and labels */
  dir: Float64Array;
  /** grove: trunk length below a top-level node (0 elsewhere) */
  trunk: Float64Array;
  /** world-space room a tip has for its label (arc length to its neighbours) */
  space: Float64Array;
  rows: Row[];
  /** map: the frame of the projection and where unlocated languages are lined up */
  map: MapFrame | null;
  bounds: { x0: number; y0: number; x1: number; y1: number };
  tipCount: number;
}

export interface MapFrame {
  /** languages with a location / without */
  located: number;
  unlocated: number;
  /** top-left of the block of unlocated languages, and its caption line */
  listX: number;
  listY: number;
}

export const START_ANGLE = -Math.PI / 2;

/** deterministic pseudo-random in [0,1) per node, for organic jitter that doesn't flicker */
export const hash = (i: number, salt = 0) => {
  const s = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return s - Math.floor(s);
};

/** gently rolling ground line of a terrace */
export const groundY = (row: Row | { y: number; index: number }, x: number) =>
  row.y + 6 * Math.sin(x * 0.006 + row.index * 1.7) + 3 * Math.sin(x * 0.021 + row.index);

/** Angular weight of a tip: collapsed groups get more room the more languages they hold. */
export function tipWeight(t: Tree, i: number, expanded: Uint8Array): number {
  const hasKids = t.childStart[i + 1] > t.childStart[i];
  if (!hasKids || expanded[i]) return 1;
  return Math.max(1, Math.sqrt(t.nLang[i]));
}

export interface LayoutOptions {
  /** tall viewport (phones): one terrace per line instead of two side by side */
  portrait?: boolean;
  /** wheel: rotation in radians (clockwise) */
  rotation?: number;
  /** what branch thickness encodes (default: speakers) */
  widthBy?: WidthBy;
}

export function computeLayout(t: Tree, expanded: Uint8Array, mode: LayoutMode, opts: LayoutOptions = {}): Layout {
  const n = t.n;
  const isVisible = new Uint8Array(n);
  const isTip = new Uint8Array(n);
  const ghost = new Uint8Array(n);
  const plant = new Uint8Array(n);
  const vis: number[] = [];
  if (mode === 'map') {
    // the map shows every language, whatever is expanded; groups are invisible
    for (let i = 0; i < n; i++) {
      isVisible[i] = 1;
      vis.push(i);
      if (t.kind[i] === 3) isTip[i] = 1;
      else ghost[i] = 1;
    }
  } else {
    // Walk preorder, skipping the subtrees of collapsed nodes.
    for (let i = 0; i < n; ) {
      isVisible[i] = 1;
      vis.push(i);
      if (mode === 'grove' && i === 0) ghost[i] = 1;
      else if (i > 0 && ghost[t.parent[i]]) plant[i] = 1;
      const hasKids = t.childStart[i + 1] > t.childStart[i];
      if (hasKids && (expanded[i] || i === 0)) i++;
      else {
        isTip[i] = 1;
        i = t.end[i];
      }
    }
  }
  const L: Layout = {
    mode,
    widthBy: opts.widthBy ?? 'speakers',
    visible: Int32Array.from(vis),
    isVisible,
    isTip,
    ghost,
    plant,
    map: null,
    x: new Float64Array(n),
    y: new Float64Array(n),
    dir: new Float64Array(n).fill(START_ANGLE),
    trunk: new Float64Array(n),
    space: new Float64Array(n),
    rows: [],
    bounds: { x0: 0, y0: 0, x1: 0, y1: 0 },
    tipCount: 0,
  };
  for (const i of L.visible) if (isTip[i]) L.tipCount++;
  if (mode === 'wheel') wheel(t, expanded, L, opts.rotation ?? 0);
  else if (mode === 'map') map(t, L);
  else grove(t, expanded, L, !!opts.portrait);
  return L;
}

// ------------------------------------------------------------------ grove

const CONE = 1.32; // half-angle of a crown (radians from vertical)
const ARC = 7; // world units of crown arc per tip unit
const ROW_ORDER = [0, 1, 2, 3, 4, 5, 6]; // macroarea index; 6 = isolates & non-genealogical groups
const ROW_LABELS = ['Africa', 'Eurasia', 'Papunesia', 'Australia', 'North America', 'South America', 'Isolates & other groups'];

interface Plant {
  f: number;
  nodes: number[]; // visible nodes of this tree (preorder, f first)
  minX: number;
  maxX: number;
  height: number; // highest point above the ground
}

/** Split the visible preorder list into one segment per plant, and shape each one. */
function shapePlants(t: Tree, expanded: Uint8Array, L: Layout): Plant[] {
  const { visible, plant } = L;
  const plants: Plant[] = [];
  for (let k = 0; k < visible.length; ) {
    const f = visible[k];
    if (!plant[f]) { k++; continue; }
    const nodes: number[] = [];
    while (k < visible.length && visible[k] < t.end[f]) nodes.push(visible[k++]);
    plants.push({ f, nodes, minX: 0, maxX: 0, height: 0 });
  }
  const lo = new Float64Array(t.n), hi = new Float64Array(t.n);
  for (const P of plants) shapePlant(t, expanded, L, P, lo, hi);
  return plants;
}

/** a closed tree's footprint around its base: half width and height */
function saplingSize(t: Tree, f: number, w: WidthBy) {
  const r = tipRadius(t, f, w);
  const h = saplingHeight(r);
  return { r, h, half: Math.max(r * 1.45, nodeWidth(t, f, w) * 0.9) + 2, height: h + 2.2 * r };
}

/** Shape one plant relative to its own base at (0, 0), growing upwards (−y). */
function shapePlant(t: Tree, expanded: Uint8Array, L: Layout, P: Plant, lo: Float64Array, hi: Float64Array) {
  const { isTip, x, y, dir, trunk, space, widthBy: wb } = L;
  {
    const f = P.f;
    if (isTip[f]) {
      const { h, half, height } = saplingSize(t, f, wb);
      x[f] = 0;
      y[f] = -h;
      trunk[f] = h;
      dir[f] = -Math.PI / 2;
      P.minX = -half;
      P.maxX = half;
      P.height = height;
      space[f] = 2 * half;
      return;
    }
    // crown: tips spread over an upward cone, internal nodes at the middle of their children
    let units = 0, depth = 1;
    const w = new Map<number, number>();
    for (const i of P.nodes) {
      const d = t.depth[i] - t.depth[f];
      if (d > depth) depth = d;
      if (isTip[i]) {
        const wi = tipWeight(t, i, expanded);
        w.set(i, wi);
        units += wi;
      }
    }
    // a grown crown is at least as big as the canopy it grew from, and big enough for its tips
    const R = Math.max(1.3 * tipRadius(t, f, wb), (units * ARC) / (2 * CONE), depth * 18, 24, 1.2 * nodeWidth(t, f, wb));
    const T = 10 + 0.32 * R;
    const angle = new Map<number, number>();
    let cur = 0;
    for (const i of P.nodes) {
      if (!isTip[i]) continue;
      const wi = w.get(i)!;
      const a0 = -Math.PI / 2 - CONE + (cur / units) * 2 * CONE;
      const slot = (wi / units) * 2 * CONE;
      angle.set(i, a0 + slot / 2);
      cur += wi;
      lo[i] = slot; // stash slot
    }
    for (const i of P.nodes) if (!isTip[i]) { lo[i] = Infinity; hi[i] = -Infinity; }
    for (let k = P.nodes.length - 1; k >= 0; k--) {
      const i = P.nodes[k];
      if (!isTip[i]) angle.set(i, (lo[i] + hi[i]) / 2);
      if (i === f) break;
      const p = t.parent[i];
      const a = angle.get(i)!;
      if (a < lo[p]) lo[p] = a;
      if (a > hi[p]) hi[p] = a;
    }
    let minX = 0, maxX = 0, top = T;
    for (const i of P.nodes) {
      if (i === f) {
        x[i] = 0;
        y[i] = -T;
        dir[i] = -Math.PI / 2;
        trunk[i] = T;
        continue;
      }
      const d = t.depth[i] - t.depth[f];
      // inner limbs are long, outer twigs short; a little jitter keeps it organic
      const r = R * Math.pow(d / depth, 0.8) * (1 + 0.14 * (hash(i, 1) - 0.5));
      const a = angle.get(i)! + (isTip[i] ? 0 : 0.04 * (hash(i, 2) - 0.5));
      x[i] = r * Math.cos(a);
      y[i] = -T + r * Math.sin(a);
      dir[i] = a;
      if (isTip[i]) space[i] = lo[i] * r;
      const leaf = isTip[i] ? tipRadius(t, i, wb) * (t.kind[i] === 3 ? 2.6 : 2.2) : 0;
      minX = Math.min(minX, x[i] - leaf);
      maxX = Math.max(maxX, x[i] + leaf);
      top = Math.max(top, -y[i] + leaf);
    }
    P.minX = minX - 4;
    P.maxX = maxX + 4;
    P.height = top;
  }
}

function grove(t: Tree, expanded: Uint8Array, L: Layout, portrait: boolean) {
  const { x, y } = L;
  const plants = shapePlants(t, expanded, L);

  // ---- group plants into terraces by macroarea; biggest in the middle of each terrace
  const rowOf = (f: number) => (t.flag[f] & (FLAG_PSEUDO | FLAG_ISOLATES) || t.area[f] >= 6 ? 6 : t.area[f]);
  const byRow = new Map<number, Plant[]>();
  for (const P of plants) {
    const r = rowOf(P.f);
    if (!byRow.has(r)) byRow.set(r, []);
    byRow.get(r)!.push(P);
  }
  // terraces: arrange each one's plants biggest-in-the-middle, measure it
  interface Terrace { r: number; label: string; ordered: Plant[]; baseX: number[]; width: number; height: number }
  const measure = (r: number, label: string, ordered: Plant[]): Terrace => {
    let cursor = 60;
    const baseX: number[] = [];
    for (const P of ordered) {
      const width = P.maxX - P.minX;
      const bx = cursor - P.minX;
      baseX.push(bx);
      cursor = bx + P.maxX + 8 + 0.05 * width;
    }
    return { r, label, ordered, baseX, width: cursor + 60, height: Math.max(...ordered.map((P) => P.height)) };
  };
  const terraces = new Map<number, Terrace[]>();
  for (const r of ROW_ORDER) {
    const list = byRow.get(r);
    if (!list) continue;
    list.sort((a, b) => t.nLang[b.f] - t.nLang[a.f] || a.f - b.f);
    const left: Plant[] = [], right: Plant[] = [];
    list.forEach((P, k) => (k % 2 ? left : right).push(P));
    terraces.set(r, [measure(r, ROW_LABELS[r], [...left.reverse(), ...right])]);
  }
  if (portrait) {
    // tall screens: wrap long terraces onto several lines of at most ~half the widest one
    const widest = Math.max(...[...terraces.values()].map((ts) => ts[0].width));
    const maxPlant = Math.max(...plants.map((P) => P.maxX - P.minX));
    const limit = Math.max(maxPlant + 140, widest * 0.5);
    for (const [r, [T]] of terraces) {
      if (T.width <= limit) continue;
      const parts: Terrace[] = [];
      let chunk: Plant[] = [];
      let w = 120;
      for (const P of T.ordered) {
        const pw = (P.maxX - P.minX) * 1.05 + 8;
        if (chunk.length && w + pw > limit) {
          parts.push(measure(r, parts.length ? '' : T.label, chunk));
          chunk = [];
          w = 120;
        }
        chunk.push(P);
        w += pw;
      }
      if (chunk.length) parts.push(measure(r, parts.length ? '' : T.label, chunk));
      terraces.set(r, parts);
    }
  }

  // lines of terraces side by side (paired by region), lines stacked top to bottom.
  // Gaps scale with the scene so that, at the zoom that fits it, there is screen room
  // for the name tags under each ground line.
  const lines = portrait
    ? LINES.flat().flatMap((r) => (terraces.get(r) ?? []).map((T) => [T]))
    : LINES.map((line) => line.flatMap((r) => terraces.get(r) ?? [])).filter((l) => l.length);
  const gap = 160;
  const sceneW = Math.max(...lines.map((ts) => ts.reduce((s, x) => s + x.width, 0) + gap * (ts.length - 1)));
  const lineGap = Math.max(120, 0.045 * sceneW);
  let groundAt = 0;
  let first = true;
  let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity;
  for (const ts of lines) {
    const height = Math.max(...ts.map((x) => x.height));
    groundAt += first ? height : lineGap + height;
    first = false;
    const total = ts.reduce((s, x) => s + x.width, 0) + gap * (ts.length - 1);
    let left = -total / 2;
    for (const T of ts) {
      const row: Row = { index: L.rows.length, label: T.label, y: groundAt, x0: left, x1: left + T.width };
      T.ordered.forEach((P, k) => {
        const bx = left + T.baseX[k];
        const gy = groundY(row, bx);
        for (const i of P.nodes) {
          x[i] += bx;
          y[i] += gy;
        }
      });
      L.rows.push(row);
      bx0 = Math.min(bx0, row.x0);
      bx1 = Math.max(bx1, row.x1);
      left += T.width + gap;
    }
    by0 = Math.min(by0, groundAt - height);
  }
  x[0] = 0;
  y[0] = 0;
  L.bounds = { x0: bx0, y0: by0, x1: bx1, y1: groundAt + Math.max(50, 0.03 * sceneW) };
}

// terraces that share a ground line: Eurasia | Africa, Papunesia | Australia, the Americas, the rest
const LINES = [[1, 0], [2, 3], [4, 5], [6]];

// ------------------------------------------------------------------ map

/**
 * Equal Earth projection (Šavrič, Patterson & Jenny 2018): equal-area, so dot areas and
 * land areas compare fairly. Centred on 11°E so the seam runs through the Bering Strait.
 * Returns world units; north is up (−y).
 */
export const MAP_LON0 = 11;
export const MAP_SCALE = 1000;
const EE = { A1: 1.340264, A2: -0.081106, A3: 0.000893, A4: 0.003796, M: Math.sqrt(3) / 2 };
/** longitude relative to the map's centre, in (−180, 180] */
export const relLon = (lon: number) => {
  const r = (((lon - MAP_LON0) % 360) + 540) % 360 - 180;
  return r === -180 ? 180 : r;
};
/** project a longitude already relative to the centre (may run a little past ±180) */
export function projectRel(rlon: number, lat: number): [number, number] {
  const { A1, A2, A3, A4, M } = EE;
  const lam = (rlon * Math.PI) / 180, phi = (lat * Math.PI) / 180;
  const th = Math.asin(M * Math.sin(phi)), t2 = th * th, t6 = t2 * t2 * t2;
  const x = (lam * Math.cos(th)) / (M * (A1 + 3 * A2 * t2 + t6 * (7 * A3 + 9 * A4 * t2)));
  const y = th * (A1 + A2 * t2 + t6 * (A3 + A4 * t2));
  return [x * MAP_SCALE, -y * MAP_SCALE];
}
export const project = (lon: number, lat: number) => projectRel(relLon(lon), lat);
/** the map's outline: x at ±180°, y at ±90° */
export const MAP_HALF_W = projectRel(180, 0)[0];
export const MAP_HALF_H = -projectRel(0, 90)[1];

/** spacing of the grid of languages without coordinates */
const LIST_STEP = 22;

function map(t: Tree, L: Layout) {
  const { x, y, visible } = L;
  const n = t.n;
  const unlocated: number[] = [];
  let located = 0;
  for (const i of visible) {
    if (t.kind[i] !== 3) continue;
    if (Number.isFinite(t.lat[i]) && Number.isFinite(t.lon[i])) {
      [x[i], y[i]] = project(t.lon[i], t.lat[i]);
      located++;
    } else unlocated.push(i);
  }
  // languages without a location: a tidy block under the map, in tree order (so families stay together)
  const listX = -MAP_HALF_W, listY = MAP_HALF_H + 120;
  const perRow = Math.max(1, Math.floor((2 * MAP_HALF_W) / LIST_STEP));
  unlocated.forEach((i, k) => {
    x[i] = listX + (k % perRow) * LIST_STEP + LIST_STEP / 2;
    y[i] = listY + 40 + Math.floor(k / perRow) * LIST_STEP;
  });
  const bottom = unlocated.length ? listY + 40 + Math.ceil(unlocated.length / perRow) * LIST_STEP : MAP_HALF_H;
  // groups sit at the mean position of their located languages (or of all, if none is located)
  const sx = new Float64Array(n), sy = new Float64Array(n), c = new Int32Array(n);
  const ax = new Float64Array(n), ay = new Float64Array(n), ac = new Int32Array(n);
  for (let i = n - 1; i >= 0; i--) {
    if (t.kind[i] === 3) {
      if (Number.isFinite(t.lat[i]) && Number.isFinite(t.lon[i])) { sx[i] += x[i]; sy[i] += y[i]; c[i]++; }
      ax[i] += x[i]; ay[i] += y[i]; ac[i]++;
    }
    const p = t.parent[i];
    if (p >= 0) { sx[p] += sx[i]; sy[p] += sy[i]; c[p] += c[i]; ax[p] += ax[i]; ay[p] += ay[i]; ac[p] += ac[i]; }
  }
  for (let i = 0; i < n; i++) {
    if (t.kind[i] === 3) continue;
    if (c[i]) { x[i] = sx[i] / c[i]; y[i] = sy[i] / c[i]; }
    else if (ac[i]) { x[i] = ax[i] / ac[i]; y[i] = ay[i] / ac[i]; }
  }
  L.map = { located, unlocated: unlocated.length, listX, listY };
  L.bounds = { x0: -MAP_HALF_W - 30, y0: -MAP_HALF_H - 30, x1: MAP_HALF_W + 30, y1: bottom + 30 };
}

// ------------------------------------------------------------------ wheel

export const RING0 = 320;
export const RING_STEP = 95;
const MIN_ARC_PER_UNIT = 0.8;

function wheel(t: Tree, expanded: Uint8Array, L: Layout, rotation: number) {
  const { visible, isTip, x, y, dir, space } = L;
  const n = t.n;
  const angle = new Float64Array(n);
  const slot = new Float64Array(n);
  let units = 0;
  let prevTop = -1;
  const w = new Float64Array(n);
  const gapBefore = new Float64Array(n);
  let maxVisDepth = 0;
  for (const i of visible) {
    if (t.depth[i] > maxVisDepth) maxVisDepth = t.depth[i];
    if (t.parent[i] === 0) {
      if (prevTop >= 0) {
        const g = t.area[i] !== t.area[prevTop] || t.flag[i] !== t.flag[prevTop] ? 2.5 : 0.35;
        gapBefore[i] = g;
        units += g;
      }
      prevTop = i;
    }
    if (isTip[i]) {
      w[i] = tipWeight(t, i, expanded);
      units += w[i];
    }
  }
  units += 2.5;
  const perUnit = (2 * Math.PI) / Math.max(units, 1);
  let cursor = 1.25;
  for (const i of visible) {
    cursor += gapBefore[i];
    if (isTip[i]) {
      angle[i] = START_ANGLE + rotation + (cursor + w[i] / 2) * perUnit;
      slot[i] = w[i] * perUnit;
      cursor += w[i];
    }
  }
  const lo = new Float64Array(n).fill(Infinity);
  const hi = new Float64Array(n).fill(-Infinity);
  for (let k = visible.length - 1; k >= 0; k--) {
    const i = visible[k];
    if (!isTip[i]) angle[i] = (lo[i] + hi[i]) / 2;
    const p = t.parent[i];
    if (p >= 0) {
      if (angle[i] < lo[p]) lo[p] = angle[i];
      if (angle[i] > hi[p]) hi[p] = angle[i];
    }
  }
  angle[0] = START_ANGLE + rotation;
  const ring0 = Math.max(RING0, (units * MIN_ARC_PER_UNIT * 6) / (2 * Math.PI));
  const step = RING_STEP * Math.sqrt(ring0 / RING0);
  const ring = (d: number) => (d === 0 ? 0 : ring0 + (d - 1) * step);
  let m = 0;
  for (const i of visible) {
    const r = ring(t.depth[i]);
    x[i] = r * Math.cos(angle[i]);
    y[i] = r * Math.sin(angle[i]);
    dir[i] = angle[i];
    if (isTip[i]) space[i] = slot[i] * r;
    m = Math.max(m, r + (isTip[i] ? 2.6 * tipRadius(t, i, L.widthBy) : 0));
  }
  L.bounds = { x0: -m, y0: -m, x1: m, y1: m };
}
