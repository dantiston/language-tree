// Compact, array-based representation of the language tree.
// Nodes are stored in preorder, so the subtree of node i is the index range [i, end[i]).

export const KIND_GROUP = 0;
export const KIND_FAMILY = 1;
export const KIND_SUBGROUP = 2;
export const KIND_LANGUAGE = 3;

export const FLAG_PSEUDO = 1;
export const FLAG_ISOLATES = 2;

export interface RawTree {
  meta: {
    generated: string;
    glottologCommit?: string;
    counts: { nodes: number; languages: number; families: number; isolates: number; withSpeakers: number };
    areas: string[];
    sources: Record<string, string>;
  };
  id: string[];
  name: string[];
  parent: number[];
  kind: number[];
  nLang: number[];
  spk: number[];
  spkKnown: number[];
  aes: number[];
  area: number[];
  flag: number[];
  iso: string[];
  alt: string[];
  /** language locations in tenths of a degree (null when unknown; absent in older dumps) */
  lat?: (number | null)[];
  lon?: (number | null)[];
}

export interface RawDetails {
  qid: string[];
  wiki: string[];
  lat: (number | null)[];
  lon: (number | null)[];
  spkYear: number[];
  spkSrc: string[];
  l2: number[];
  category: string[];
  wals: Record<string, [string, string, string, string]>;
}

export interface Tree {
  n: number;
  meta: RawTree['meta'];
  id: string[];
  name: string[];
  iso: string[];
  alt: string[];
  parent: Int32Array;
  kind: Uint8Array;
  flag: Uint8Array;
  area: Uint8Array;
  aes: Uint8Array;
  nLang: Int32Array;
  spk: Float64Array;
  spkKnown: Int32Array;
  depth: Uint8Array;
  end: Int32Array;
  /** CSR children lists */
  childStart: Int32Array;
  childList: Int32Array;
  /** index of the top-level ancestor (child of root); root maps to itself */
  top: Int32Array;
  maxDepth: number;
  byId: Map<string, number>;
  /** language location in degrees (NaN when unknown or not a language) */
  lat: Float32Array;
  lon: Float32Array;
}

export function buildTree(raw: RawTree): Tree {
  const n = raw.id.length;
  const parent = Int32Array.from(raw.parent);
  const depth = new Uint8Array(n);
  const end = new Int32Array(n);
  const top = new Int32Array(n);
  const childCount = new Int32Array(n);
  let maxDepth = 0;
  for (let i = 1; i < n; i++) {
    const p = parent[i];
    depth[i] = depth[p] + 1;
    if (depth[i] > maxDepth) maxDepth = depth[i];
    childCount[p]++;
    top[i] = p === 0 ? i : top[p];
  }
  // subtree end: walk backwards, end[i] = max(end of children) — in preorder, end[i] = i + size
  const size = new Int32Array(n).fill(1);
  for (let i = n - 1; i > 0; i--) size[parent[i]] += size[i];
  for (let i = 0; i < n; i++) end[i] = i + size[i];

  const childStart = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) childStart[i + 1] = childStart[i] + childCount[i];
  const fill = childStart.slice(0, n);
  const childList = new Int32Array(Math.max(0, n - 1));
  for (let i = 1; i < n; i++) childList[fill[parent[i]]++] = i;

  const byId = new Map<string, number>();
  raw.id.forEach((id, i) => byId.set(id, i));

  return {
    n,
    meta: raw.meta,
    id: raw.id,
    name: raw.name,
    iso: raw.iso,
    alt: raw.alt,
    parent,
    kind: Uint8Array.from(raw.kind),
    flag: Uint8Array.from(raw.flag),
    area: Uint8Array.from(raw.area),
    aes: Uint8Array.from(raw.aes),
    nLang: Int32Array.from(raw.nLang),
    spk: Float64Array.from(raw.spk),
    spkKnown: Int32Array.from(raw.spkKnown),
    depth,
    end,
    childStart,
    childList,
    top,
    maxDepth,
    byId,
    lat: Float32Array.from({ length: n }, (_, i) => (raw.lat?.[i] == null ? NaN : raw.lat[i]! / 10)),
    lon: Float32Array.from({ length: n }, (_, i) => (raw.lon?.[i] == null ? NaN : raw.lon[i]! / 10)),
  };
}

export function childrenOf(t: Tree, i: number): Int32Array {
  return t.childList.subarray(t.childStart[i], t.childStart[i + 1]);
}

export function hasChildren(t: Tree, i: number): boolean {
  return t.childStart[i + 1] > t.childStart[i];
}

export function ancestors(t: Tree, i: number): number[] {
  const out: number[] = [];
  for (let p = t.parent[i]; p >= 0; p = t.parent[p]) out.push(p);
  return out.reverse();
}

export function isAncestor(t: Tree, a: number, b: number): boolean {
  return a <= b && b < t.end[a];
}

export async function loadTree(base: string): Promise<Tree> {
  const res = await fetch(`${base}data/tree.json`);
  if (!res.ok) throw new Error(`Could not load tree data (${res.status})`);
  return buildTree(await res.json());
}

/** land outlines for the map: rings of [lon, lat, lon, lat, …] (Natural Earth 1:110m) */
let landPromise: Promise<number[][]> | null = null;
export function loadLand(base: string): Promise<number[][]> {
  if (!landPromise) {
    landPromise = fetch(`${base}data/land.json`).then((r) => {
      if (!r.ok) throw new Error(`land ${r.status}`);
      return r.json();
    });
    landPromise.catch(() => (landPromise = null));
  }
  return landPromise;
}

let detailsPromise: Promise<RawDetails> | null = null;
export function loadDetails(base: string): Promise<RawDetails> {
  if (!detailsPromise) {
    detailsPromise = fetch(`${base}data/details.json`).then((r) => {
      if (!r.ok) throw new Error(`details ${r.status}`);
      return r.json();
    });
    detailsPromise.catch(() => (detailsPromise = null));
  }
  return detailsPromise;
}
