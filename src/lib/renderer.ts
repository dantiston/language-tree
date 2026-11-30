// Canvas2D renderer for the language grove, the radial "wheel" and the dot map.
//
// Visual encoding (trees)
//   branch / trunk thickness  ∝ √(L1 speakers) by default (cross-section ∝ speakers), or
//                              ∝ √(languages) – see WidthBy; no speaker data: pale, dashed
//   canopy of a closed branch  area ∝ languages (or, with thickness by languages, Σ leaf areas)
//   leaf area                  ∝ L1 speakers of a language; zoomed out it becomes a blossom
//   foliage hue                macroarea → family; branches are bark tinted by the family hue
//   leaf opacity               endangerment (extinct / no data: outline only)
// Map: one dot per language at its Glottolog location, area ∝ speakers (fixed screen size),
//   coloured by family, region or vitality.
//
// Performance: one canvas transform for the scene; branches batched into one path per
// (bark colour, width bucket); leaves batched per (colour, vitality); off-screen geometry
// culled; labels are level-of-detail with a screen-space occupancy grid.

import { select, type Selection } from 'd3-selection';
import { zoom as d3zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import type { Tree } from './tree';
import { KIND_LANGUAGE } from './tree';
import {
  computeLayout, branchWidth, nodeWidth, groundY, hash, leafRadius, tipRadius, projectRel, relLon,
  type Layout, type LayoutMode, type Row, type WidthBy,
} from './layout';
import { AREA_SWATCH, VITALITY_COLORS, NO_AREA } from './colors';

export type ColorBy = 'family' | 'region' | 'vitality';

/** how far along its branch a tip's glyph is centred, as a fraction of its radius */
const LEAF_OFF = 1.2;
const CANOPY_OFF = 0.75;
/**
 * Blossoms keep speaker numbers readable at any zoom: a language's glyph is never smaller
 * on screen than a disc of BLOOM px radius per √(100 M speakers) – about 28 px for Mandarin,
 * 9 px for 100 M, 1 px for 1 M. Close up, the leaf's own (world) size takes over.
 */
const BLOOM = 9;
const bloomPx = (spk: number) => BLOOM * Math.sqrt(Math.max(0, spk) / 1e8);
/** map dots use the blossom scale, with a minimum so that small languages stay visible */
const MIN_DOT = 1.8;
const dotPx = (spk: number) => Math.max(MIN_DOT, bloomPx(spk));
/** minimum on-screen limb thickness per √(100 M speakers) (thickness by speakers) */
const LIMB_PX = 1.6;
/** spin friction (1/s) after a flick of the wheel */
const SPIN_FRICTION = 1.4;
import { AES_ALPHA, type Palette } from './colors';

const HIGHLIGHT = '#ffd27a';
const LABEL = 'rgba(232, 236, 226, 0.94)';
const LABEL_DIM = 'rgba(232, 236, 226, 0.32)';
const BG = '#0b1120';
const FONT = '"Inter", "Segoe UI", system-ui, -apple-system, sans-serif';
const TAU = Math.PI * 2;

export interface RendererEvents {
  onHover?: (idx: number, clientX: number, clientY: number) => void;
  onClick?: (idx: number, ev: MouseEvent) => void;
}

interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const wrapAngle = (a: number) => ((((a + Math.PI) % TAU) + TAU) % TAU) - Math.PI;

export class TreeRenderer {
  readonly tree: Tree;
  readonly palette: Palette;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private events: RendererEvents;

  expanded: Uint8Array;
  mode: LayoutMode = 'grove';
  private portrait = false;
  layout: Layout;

  // animated state: current / from / to for x, y, growth direction and trunk length
  private cur: { x: Float64Array; y: Float64Array; d: Float64Array; tr: Float64Array };
  private from: { x: Float64Array; y: Float64Array; d: Float64Array; tr: Float64Array };
  private to: { x: Float64Array; y: Float64Array; d: Float64Array; tr: Float64Array };
  private rowsFrom: Row[] = [];
  private rowsCur: Row[] = [];
  private exiting: Uint8Array;
  private drawSet: Int32Array;
  private anim: { start: number; dur: number } | null = null;
  private camAnim: { start: number; dur: number; from: ZoomTransform; to: ZoomTransform; followNodes: boolean } | null =
    null;

  private transform: ZoomTransform = zoomIdentity;
  private zoomBehavior: ZoomBehavior<HTMLCanvasElement, unknown>;
  private sel: Selection<HTMLCanvasElement, unknown, null, undefined>;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private raf = 0;

  // highlight state
  private onPath: Uint8Array;
  private isMatch: Uint8Array;
  private hasHighlight = false;
  selected = -1;
  hover = -1;

  // hit testing grid (world space, built from layout targets)
  private gridCell = 24;
  /** world distance within which a pointer can hit a node's glyph (largest visible canopy) */
  private maxReach = 30;
  private grid = new Map<number, number[]>();
  private gridDirty = false;
  private maxBloom = 0;
  private plants: Int32Array = new Int32Array(0);

  // wheel rotation (radians) and spin momentum (rad/s)
  rotation = 0;
  private spinVel = 0;
  private lastFrame = 0;
  private spinDrag: { a: number; t: number; moved: boolean } | null = null;
  private suppressClick = false;

  /** what branch thickness encodes, and how the map colours its dots */
  widthBy: WidthBy = 'speakers';
  colorBy: ColorBy = 'family';
  /** the map: land outline and frame (projected once), dots biggest first, lit-up languages */
  private landPath: Path2D | null = null;
  private framePath: Path2D | null = null;
  private gratPath: Path2D | null = null;
  private dotOrder: Int32Array | null = null;
  private lit: Uint8Array;
  private hasLit = false;

  private labelW: Float32Array;
  private tagW: Float32Array;
  private internalByPriority: Int32Array = new Int32Array(0);

  insets: Insets = { top: 70, right: 20, bottom: 20, left: 20 };
  /** draw-time counters (used by the smoke test) */
  stats = { frames: 0, totalMs: 0, maxMs: 0 };

  constructor(canvas: HTMLCanvasElement, tree: Tree, palette: Palette, events: RendererEvents = {}) {
    this.canvas = canvas;
    this.tree = tree;
    this.palette = palette;
    this.events = events;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('Canvas 2D not supported');
    this.ctx = ctx;
    const n = tree.n;
    const mk = () => ({ x: new Float64Array(n), y: new Float64Array(n), d: new Float64Array(n), tr: new Float64Array(n) });
    this.cur = mk();
    this.from = mk();
    this.to = mk();
    this.expanded = new Uint8Array(n);
    this.exiting = new Uint8Array(n);
    this.onPath = new Uint8Array(n);
    this.isMatch = new Uint8Array(n);
    this.lit = new Uint8Array(n);
    this.labelW = new Float32Array(n).fill(-1);
    this.tagW = new Float32Array(n).fill(-1);

    const r0 = canvas.getBoundingClientRect();
    this.portrait = r0.height > r0.width * 1.1;
    this.layout = this.compute(this.expanded);
    this.snap(this.layout);
    this.drawSet = this.layout.visible;
    this.rowsCur = this.layout.rows;
    this.afterLayout();

    this.sel = select(canvas);
    this.zoomBehavior = d3zoom<HTMLCanvasElement, unknown>()
      .scaleExtent([0.01, 400])
      .clickDistance(4)
      // Shift + drag / scroll spins the wheel instead of panning / zooming
      .filter((e: MouseEvent & WheelEvent) => (!e.ctrlKey || e.type === 'wheel') && !e.button && !(this.mode === 'wheel' && e.shiftKey))
      .on('zoom', (e) => {
        this.transform = e.transform;
        this.requestDraw();
      });
    this.sel.call(this.zoomBehavior).on('dblclick.zoom', null);

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerleave', () => this.setHover(-1, 0, 0));
    canvas.addEventListener('click', this.onCanvasClick);

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(canvas);
    this.resize();
  }

  private snap(L: Layout) {
    for (const i of L.visible) {
      this.cur.x[i] = this.to.x[i] = L.x[i];
      this.cur.y[i] = this.to.y[i] = L.y[i];
      this.cur.d[i] = this.to.d[i] = L.dir[i];
      this.cur.tr[i] = this.to.tr[i] = L.trunk[i];
    }
  }

  // ------------------------------------------------------------------ state

  /**
   * Replace the expansion state; animates the transition.
   * With an anchor node, the camera follows so that node stays put on screen.
   */
  private compute(ex: Uint8Array) {
    return computeLayout(this.tree, ex, this.mode, { portrait: this.portrait, rotation: this.rotation, widthBy: this.widthBy });
  }

  /** radius of a tip's glyph and thickness of a node's branch, for the current encoding */
  private tipR(i: number) {
    return tipRadius(this.tree, i, this.widthBy);
  }
  private widthOf(i: number) {
    return nodeWidth(this.tree, i, this.widthBy);
  }
  /**
   * Drawn thickness at zoom k. By speakers, a limb is never thinner on screen than LIMB_PX per
   * √(100 M speakers), so the big limbs stay visible when everything is open and zoomed out
   * (Indo-European's trunk ≈ 9 px); close up, the true world thickness takes over.
   */
  private drawWidth(i: number, k: number) {
    const w = this.widthOf(i);
    return this.widthBy === 'speakers' ? Math.max(w, (LIMB_PX * Math.sqrt(this.tree.spk[i] / 1e8)) / k) : w;
  }

  /** switch what branch thickness encodes (canopies change too, so the trees re-grow) */
  setWidthBy(w: WidthBy) {
    if (w === this.widthBy) return;
    this.widthBy = w;
    this.setExpanded(this.expanded, true);
  }

  setColorBy(c: ColorBy) {
    this.colorBy = c;
    this.requestDraw();
  }

  /**
   * The map's land (rings of lon/lat pairs), projected once into a Path2D. A ring that crosses
   * the map's seam is kept whole on the side where most of it lies (it pokes slightly past the edge).
   */
  setLand(rings: number[][]) {
    const path = new Path2D();
    for (const r of rings) {
      const rel: number[] = [];
      let pos = 0;
      for (let j = 0; j < r.length; j += 2) {
        const v = relLon(r[j]);
        rel.push(v);
        if (v > 0) pos++;
      }
      const span = Math.max(...rel) - Math.min(...rel);
      const east = pos * 2 >= rel.length;
      for (let j = 0; j < rel.length; j++) {
        let v = rel[j];
        if (span > 180) v = east ? (v < -90 ? v + 360 : v) : v > 90 ? v - 360 : v;
        const [x, y] = projectRel(v, r[2 * j + 1]);
        if (j === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      }
      path.closePath();
    }
    this.landPath = path;
    this.requestDraw();
  }

  /** the map's outline (the projection's edge) and a 30° graticule */
  private mapFrame() {
    if (this.framePath) return;
    const frame = new Path2D();
    for (let lat = -90; lat <= 90; lat += 2) {
      const [x, y] = projectRel(180, lat);
      if (lat === -90) frame.moveTo(x, y);
      else frame.lineTo(x, y);
    }
    for (let lat = 90; lat >= -90; lat -= 2) {
      const [x, y] = projectRel(-180, lat);
      frame.lineTo(x, y);
    }
    frame.closePath();
    const grat = new Path2D();
    for (let lon = -150; lon <= 150; lon += 30) {
      for (let lat = -90; lat <= 90; lat += 3) {
        const [x, y] = projectRel(lon, lat);
        if (lat === -90) grat.moveTo(x, y);
        else grat.lineTo(x, y);
      }
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      for (let lon = -180; lon <= 180; lon += 3) {
        const [x, y] = projectRel(lon, lat);
        if (lon === -180) grat.moveTo(x, y);
        else grat.lineTo(x, y);
      }
    }
    this.framePath = frame;
    this.gratPath = grat;
  }

  setExpanded(next: Uint8Array, animate = true, anchor = -1) {
    const old = this.layout;
    const nl = this.compute(next);
    this.expanded = next;
    this.startTransition(old, nl, animate);
    if (anchor >= 0 && old.isVisible[anchor] && nl.isVisible[anchor]) {
      const { k, x, y } = this.transform;
      const sx = x + k * old.x[anchor], sy = y + k * old.y[anchor];
      const to = zoomIdentity.translate(sx - k * nl.x[anchor], sy - k * nl.y[anchor]).scale(k);
      if (Math.abs(to.x - x) + Math.abs(to.y - y) > 0.5) this.moveCamera(to, animate, this.anim?.dur ?? 500, true);
    }
  }

  setMode(mode: LayoutMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.spinVel = 0;
    this.setExpanded(this.expanded, true);
  }

  // ------------------------------------------------------------------ wheel spin

  /**
   * Turn the wheel by delta radians about its centre. Rotates the layout and the animation
   * state in place (cheap enough for every frame of a drag); the hit grid is rebuilt lazily.
   */
  spinBy(delta: number) {
    if (this.mode !== 'wheel' || !delta) return;
    this.rotation = wrapAngle(this.rotation + delta);
    const c = Math.cos(delta), s = Math.sin(delta);
    const rot = (X: Float64Array, Y: Float64Array, D: Float64Array, i: number) => {
      const x = X[i], y = Y[i];
      X[i] = x * c - y * s;
      Y[i] = x * s + y * c;
      D[i] += delta;
    };
    const L = this.layout;
    for (const i of L.visible) rot(L.x, L.y, L.dir, i);
    for (const i of this.drawSet) {
      rot(this.cur.x, this.cur.y, this.cur.d, i);
      rot(this.to.x, this.to.y, this.to.d, i);
      rot(this.from.x, this.from.y, this.from.d, i);
    }
    this.gridDirty = true;
    this.requestDraw();
  }

  /** give the wheel a push (rad/s); it slows down by itself */
  flick(velocity: number) {
    if (this.mode !== 'wheel') return;
    this.spinVel += velocity;
    this.lastFrame = 0;
    this.requestDraw();
  }

  /** angle of a screen point around the wheel's centre */
  private angleAt(clientX: number, clientY: number) {
    const rect = this.canvas.getBoundingClientRect();
    return Math.atan2(clientY - rect.top - this.transform.y, clientX - rect.left - this.transform.x);
  }

  private onPointerDown = (e: PointerEvent) => {
    this.suppressClick = false;
    if (this.mode !== 'wheel' || !e.shiftKey || e.button) return;
    this.spinVel = 0;
    this.spinDrag = { a: this.angleAt(e.clientX, e.clientY), t: performance.now(), moved: false };
    this.canvas.setPointerCapture(e.pointerId);
  };

  private onPointerUp = () => {
    if (!this.spinDrag) return;
    // keep spinning if the pointer was still moving when released
    if (performance.now() - this.spinDrag.t > 80) this.spinVel = 0;
    if (this.spinDrag.moved) this.suppressClick = true;
    this.spinDrag = null;
    this.lastFrame = 0;
    this.requestDraw();
  };

  private onWheel = (e: WheelEvent) => {
    if (this.mode !== 'wheel' || !e.shiftKey) return;
    e.preventDefault();
    this.spinVel = 0;
    this.spinBy((e.deltaY || e.deltaX) * 0.0025);
  };

  private startTransition(old: Layout, nl: Layout, animate: boolean) {
    const t = this.tree;
    const { cur, from, to } = this;
    const nearest = (i: number, vis: Uint8Array) => {
      let a = i;
      while (a > 0 && !vis[a]) a = t.parent[a];
      return a;
    };
    const union: number[] = [];
    this.exiting.fill(0);
    for (const i of nl.visible) {
      const src = old.isVisible[i] ? i : nearest(i, old.isVisible);
      from.x[i] = cur.x[src];
      from.y[i] = cur.y[src];
      from.d[i] = cur.d[src];
      from.tr[i] = src === i ? cur.tr[i] : 0;
      to.x[i] = nl.x[i];
      to.y[i] = nl.y[i];
      to.d[i] = nl.dir[i];
      to.tr[i] = nl.trunk[i];
      union.push(i);
    }
    for (const i of this.drawSet) {
      if (nl.isVisible[i]) continue;
      const dst = nearest(i, nl.isVisible);
      from.x[i] = cur.x[i];
      from.y[i] = cur.y[i];
      from.d[i] = cur.d[i];
      from.tr[i] = cur.tr[i];
      to.x[i] = nl.x[dst];
      to.y[i] = nl.y[dst];
      to.d[i] = nl.dir[dst];
      to.tr[i] = 0;
      this.exiting[i] = 1;
      union.push(i);
    }
    this.rowsFrom = this.rowsCur;
    this.layout = nl;
    this.afterLayout();
    if (!animate) {
      this.snap(nl);
      this.rowsCur = nl.rows;
      this.drawSet = nl.visible;
      this.anim = null;
    } else {
      this.drawSet = Int32Array.from(union);
      this.anim = { start: performance.now(), dur: union.length > 6000 ? 650 : 520 };
    }
    this.requestDraw();
  }

  /** a language drawn as a leaf on a branch (not a language standing as its own little tree) */
  private isLeaf(i: number, L = this.layout) {
    return this.tree.kind[i] === KIND_LANGUAGE && !L.plant[i];
  }

  /** where a node is drawn (a leaf's centre sits out along its branch; a map dot is at its place) */
  private visualCentre(i: number, L: Layout) {
    if (!L.isTip[i] || L.mode === 'map') return [L.x[i], L.y[i]] as const;
    const r = this.tipR(i);
    const off = this.isLeaf(i, L) ? LEAF_OFF * r : CANOPY_OFF * r;
    return [L.x[i] + off * Math.cos(L.dir[i]), L.y[i] + off * Math.sin(L.dir[i])] as const;
  }

  /**
   * A leaf's glyph at zoom k: its own leaf shape, or – when that would be smaller on screen
   * than its blossom – a disc whose screen area follows its speakers. [cx, cy, r, blossom]
   */
  private leafGlyph(i: number, k: number, X = this.cur.x, Y = this.cur.y, D = this.cur.d): [number, number, number, boolean] {
    const r = leafRadius(this.tree.spk[i]);
    const b = bloomPx(this.tree.spk[i]);
    const a = D[i];
    if (b >= 1.5 && b / k > r * 1.25) {
      const rb = b / k;
      return [X[i] + Math.cos(a) * rb * 1.05, Y[i] + Math.sin(a) * rb * 1.05, rb, true];
    }
    return [X[i] + Math.cos(a) * r * LEAF_OFF, Y[i] + Math.sin(a) * r * LEAF_OFF, r, false];
  }

  private afterLayout() {
    const t = this.tree;
    const L = this.layout;
    this.rebuildGrid();
    const internal: number[] = [];
    const plants: number[] = [];
    for (const i of L.visible) {
      if (L.plant[i]) plants.push(i);
      if (i !== 0 && !L.ghost[i] && (!L.isTip[i] || L.plant[i])) internal.push(i);
    }
    this.plants = Int32Array.from(plants);
    internal.sort((a, b) => this.onPath[b] - this.onPath[a] || t.nLang[b] - t.nLang[a] || t.spk[b] - t.spk[a]);
    this.internalByPriority = Int32Array.from(internal);
  }

  private rebuildGrid() {
    const t = this.tree;
    const L = this.layout;
    this.grid.clear();
    this.gridDirty = false;
    const c = this.gridCell;
    this.maxReach = 30;
    this.maxBloom = 0;
    for (const i of L.visible) {
      if (L.ghost[i]) continue;
      if (L.isTip[i]) {
        this.maxReach = Math.max(this.maxReach, 1.25 * this.tipR(i));
        if (this.isLeaf(i, L)) this.maxBloom = Math.max(this.maxBloom, bloomPx(t.spk[i]));
      }
      const [x, y] = this.visualCentre(i, L);
      const key = this.cellKey(Math.floor(x / c), Math.floor(y / c));
      let b = this.grid.get(key);
      if (!b) this.grid.set(key, (b = []));
      b.push(i);
    }
  }

  private cellKey(cx: number, cy: number) {
    return (cx + 32768) * 65536 + (cy + 32768);
  }

  /** Mark search matches; their ancestor paths are highlighted. */
  setHighlight(matches: number[]) {
    const t = this.tree;
    this.onPath.fill(0);
    this.isMatch.fill(0);
    for (const m of matches) {
      this.isMatch[m] = 1;
      for (let a = m; a >= 0; a = t.parent[a]) this.onPath[a] = 1;
    }
    this.hasHighlight = matches.length > 0;
    this.updateLit();
    this.afterLayout();
    this.requestDraw();
  }

  setSelected(i: number) {
    this.selected = i;
    this.updateLit();
    this.requestDraw();
  }

  /** map: the languages under every search match and under a selected group light up */
  private updateLit() {
    const t = this.tree;
    this.lit.fill(0);
    const groups: number[] = [];
    for (let i = 0; i < t.n; i++) if (this.isMatch[i]) groups.push(i);
    if (this.selected >= 0 && t.kind[this.selected] !== KIND_LANGUAGE) groups.push(this.selected);
    for (const g of groups) this.lit.fill(1, g, t.end[g]);
    this.hasLit = groups.length > 0;
  }

  // ------------------------------------------------------------------ camera

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    // rotating a phone re-arranges the terraces (one per line when tall)
    const portrait = rect.height > rect.width * 1.1;
    if (rect.width && portrait !== this.portrait) {
      this.portrait = portrait;
      this.setExpanded(this.expanded, false);
      this.fitAll(false);
    }
    this.requestDraw();
  }

  private bbox(nodes: Iterable<number>) {
    const L = this.layout;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (x: number, y: number) => {
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    };
    for (const i of nodes) {
      if (!L.isVisible[i]) continue;
      add(L.x[i], L.y[i]);
      if (L.trunk[i] > 0) add(L.x[i], L.y[i] + L.trunk[i]);
    }
    return { x0, y0, x1, y1 };
  }

  private fitTransform(b: { x0: number; y0: number; x1: number; y1: number }, labelPad: number, maxK = 6) {
    const { top, right, bottom, left } = this.insets;
    labelPad = Math.min(labelPad, this.width * 0.08); // phones: less room reserved for labels
    const w = Math.max(50, this.width - left - right - 2 * labelPad);
    const h = Math.max(50, this.height - top - bottom - 2 * labelPad);
    const k = Math.min(maxK, w / Math.max(b.x1 - b.x0, 1), h / Math.max(b.y1 - b.y0, 1));
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    const sx = left + labelPad + w / 2, sy = top + labelPad + h / 2;
    return zoomIdentity.translate(sx - cx * k, sy - cy * k).scale(k);
  }

  fitAll(animate = true) {
    this.moveCamera(this.fitTransform(this.layout.bounds, 30), animate);
  }

  /**
   * Fit the given nodes (and, with withPaths, their whole ancestor paths below the root).
   * With readable, zoom in further if needed so the tips' labels have room.
   */
  fitNodes(nodes: number[], animate = true, withPaths = false, readable = false) {
    if (!nodes.length) return this.fitAll(animate);
    const t = this.tree;
    const set = new Set<number>();
    if (this.layout.mode === 'map') {
      // geography: frame the dots of the languages under each node, not the tree path
      const langs: number[] = [];
      for (const m of nodes) for (let j = m; j < t.end[m]; j++) if (t.kind[j] === KIND_LANGUAGE) langs.push(j);
      nodes = langs.length ? langs : nodes;
      withPaths = false;
      readable = false;
    }
    for (const m of nodes) {
      set.add(m);
      const p = t.parent[m];
      if (p > 0 && this.layout.mode !== 'map') set.add(p);
      if (withPaths) for (let a = p; a > 0; a = t.parent[a]) set.add(a);
    }
    const b = this.bbox(set);
    if (!isFinite(b.x0)) return this.fitAll(animate);
    const minSpan = 200;
    if (b.x1 - b.x0 < minSpan) { const c = (b.x0 + b.x1) / 2; b.x0 = c - minSpan / 2; b.x1 = c + minSpan / 2; }
    if (b.y1 - b.y0 < minSpan) { const c = (b.y0 + b.y1) / 2; b.y0 = c - minSpan / 2; b.y1 = c + minSpan / 2; }
    let tf = this.fitTransform(b, 90, 8);
    if (readable) {
      const L = this.layout;
      let arc = Infinity;
      for (const m of nodes) if (L.isTip[m] && L.space[m] > 0) arc = Math.min(arc, L.space[m]);
      const kRead = Math.min(60, 13 / arc);
      if (isFinite(kRead) && kRead > tf.k) {
        const { top, right, bottom, left } = this.insets;
        const sx = left + (this.width - left - right) / 2, sy = top + (this.height - top - bottom) / 2;
        const wx = (sx - tf.x) / tf.k, wy = (sy - tf.y) / tf.k;
        tf = zoomIdentity.translate(sx - wx * kRead, sy - wy * kRead).scale(kRead);
      }
    }
    this.moveCamera(tf, animate);
  }

  /**
   * Pan (keeping zoom) so node i and its visible children are inside the free area,
   * composing with a running camera move. If they don't all fit, node i wins.
   */
  ensureVisible(i: number, margin = 50) {
    const L = this.layout;
    const t = this.tree;
    if (i < 0 || !L.isVisible[i] || !this.width) return;
    const base = this.camAnim?.to ?? this.transform;
    const sxy = (j: number) => [base.x + base.k * L.x[j], base.y + base.k * L.y[j]];
    const [nx, ny] = sxy(i);
    let bx0 = nx, bx1 = nx, by0 = ny, by1 = ny;
    for (let c = t.childStart[i]; c < t.childStart[i + 1]; c++) {
      const j = t.childList[c];
      if (!L.isVisible[j]) continue;
      const [x, y] = sxy(j);
      bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); by0 = Math.min(by0, y); by1 = Math.max(by1, y);
    }
    const { top, right, bottom, left } = this.insets;
    const x0 = left + margin, x1 = this.width - right - margin;
    const y0 = top + margin, y1 = this.height - bottom - margin;
    const shift = (lo: number, hi: number, n: number, a: number, b: number) => {
      if (hi - lo > b - a) return n < a ? a - n : n > b ? b - n : 0;
      return lo < a ? a - lo : hi > b ? b - hi : 0;
    };
    const dx = shift(bx0, bx1, nx, x0, x1);
    const dy = shift(by0, by1, ny, y0, y1);
    if (Math.abs(dx) + Math.abs(dy) < 1) return;
    const to = zoomIdentity.translate(base.x + dx, base.y + dy).scale(base.k);
    this.moveCamera(to, true, this.camAnim?.dur ?? 450, this.camAnim?.followNodes ?? false);
  }

  zoomBy(f: number) {
    const t = this.transform;
    const cx = this.width / 2, cy = this.height / 2;
    const k = Math.max(0.01, Math.min(400, t.k * f));
    const nt = zoomIdentity.translate(cx - ((cx - t.x) / t.k) * k, cy - ((cy - t.y) / t.k) * k).scale(k);
    this.moveCamera(nt, true, 260);
  }

  private moveCamera(to: ZoomTransform, animate: boolean, dur = 750, followNodes = false) {
    if (!animate || !this.width) {
      this.camAnim = null;
      this.sel.call(this.zoomBehavior.transform, to);
      return;
    }
    this.camAnim = { start: performance.now(), dur, from: this.transform, to, followNodes };
    this.requestDraw();
  }

  // ------------------------------------------------------------------ input

  private toWorld(clientX: number, clientY: number) {
    const rect = this.canvas.getBoundingClientRect();
    const t = this.transform;
    return { x: (clientX - rect.left - t.x) / t.k, y: (clientY - rect.top - t.y) / t.k };
  }

  /** nearest visible node to a screen point, or -1 */
  pick(clientX: number, clientY: number): number {
    if (this.gridDirty) this.rebuildGrid();
    const { x, y } = this.toWorld(clientX, clientY);
    const k = this.transform.k;
    const L = this.layout;
    const c = this.gridCell;
    // blossoms are sized on screen, so far out they reach further than any world-size glyph
    const reach = Math.max(10 / k, this.maxReach, (this.maxBloom * 2.2) / k);
    const cx0 = Math.floor((x - reach) / c), cx1 = Math.floor((x + reach) / c);
    const cy0 = Math.floor((y - reach) / c), cy1 = Math.floor((y + reach) / c);
    let best = -1, bestD = Infinity;
    const isMap = L.mode === 'map';
    const consider = (i: number) => {
      let nx: number, ny: number, r: number;
      if (isMap) {
        [nx, ny] = [L.x[i], L.y[i]];
        r = dotPx(this.tree.spk[i]) / k;
      } else if (L.isTip[i] && this.isLeaf(i, L)) {
        const g = this.leafGlyph(i, k, L.x, L.y, L.dir);
        [nx, ny] = g;
        r = g[3] ? g[2] : g[2] * 1.2;
      } else {
        [nx, ny] = this.visualCentre(i, L);
        // branches are as easy to hit as the thicker of the two encodings
        r = L.isTip[i] ? this.tipR(i) * 1.2 : Math.max(branchWidth(this.tree.nLang[i]), this.widthOf(i)) / 2;
      }
      const d = Math.hypot(nx - x, ny - y);
      const hit = Math.max(r, (isMap ? 6 : 9) / k);
      const score = d / hit;
      if (d <= hit && score < bestD) { bestD = score; best = i; }
    };
    if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 6000) {
      // zoomed far out: few cells are worth scanning one by one, so test the nodes directly
      for (const i of L.visible) if (!L.ghost[i]) consider(i);
    } else {
      for (let gx = cx0; gx <= cx1; gx++) {
        for (let gy = cy0; gy <= cy1; gy++) {
          const b = this.grid.get(this.cellKey(gx, gy));
          if (b) for (const i of b) consider(i);
        }
      }
    }
    if (best < 0 && L.mode === 'grove') {
      // trunks: a vertical segment below each plant's crown
      const t = this.tree;
      for (const f of this.plants) {
        const half = Math.max(branchWidth(t.nLang[f]) * 0.7, this.widthOf(f) * 0.7, 6 / k);
        if (Math.abs(x - L.x[f]) <= half && y >= L.y[f] && y <= L.y[f] + L.trunk[f]) return f;
      }
    }
    return best;
  }

  private onPointerMove = (e: PointerEvent) => {
    const sd = this.spinDrag;
    if (sd) {
      const a = this.angleAt(e.clientX, e.clientY), now = performance.now();
      const delta = wrapAngle(a - sd.a);
      const dt = Math.max(1, now - sd.t) / 1000;
      this.spinVel = 0.6 * this.spinVel + 0.4 * (delta / dt);
      if (Math.abs(delta) > 0.002) sd.moved = true;
      sd.a = a;
      sd.t = now;
      this.spinBy(delta);
      return;
    }
    if (e.buttons) return;
    this.setHover(this.pick(e.clientX, e.clientY), e.clientX, e.clientY);
  };

  private setHover(i: number, x: number, y: number) {
    this.canvas.style.cursor = i >= 0 ? 'pointer' : 'grab';
    if (i !== this.hover) {
      this.hover = i;
      this.requestDraw();
    }
    this.events.onHover?.(i, x, y);
  }

  private onCanvasClick = (e: MouseEvent) => {
    if (this.suppressClick) {
      this.suppressClick = false;
      return; // the end of a spin, not a click
    }
    this.events.onClick?.(this.pick(e.clientX, e.clientY), e);
  };

  // ------------------------------------------------------------------ animation loop

  requestDraw() {
    if (!this.raf) this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (now: number) => {
    this.raf = 0;
    let again = false;
    if (this.spinVel && !this.spinDrag) {
      const dt = this.lastFrame ? Math.min(0.05, (now - this.lastFrame) / 1000) : 1 / 60;
      this.spinBy(this.spinVel * dt);
      this.spinVel *= Math.exp(-SPIN_FRICTION * dt);
      if (Math.abs(this.spinVel) < 0.03 || this.mode !== 'wheel') this.spinVel = 0;
      else again = true;
    }
    this.lastFrame = now;
    if (this.camAnim) {
      const { start, dur, from, to, followNodes } = this.camAnim;
      const p = Math.min(1, (now - start) / dur);
      const e = followNodes ? 1 - (1 - p) ** 3 : p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;
      const k = from.k * (to.k / from.k) ** e;
      const cxw0 = (this.width / 2 - from.x) / from.k, cyw0 = (this.height / 2 - from.y) / from.k;
      const cxw1 = (this.width / 2 - to.x) / to.k, cyw1 = (this.height / 2 - to.y) / to.k;
      const cxw = cxw0 + (cxw1 - cxw0) * e, cyw = cyw0 + (cyw1 - cyw0) * e;
      this.sel.call(this.zoomBehavior.transform, zoomIdentity.translate(this.width / 2 - cxw * k, this.height / 2 - cyw * k).scale(k));
      if (p < 1) again = true;
      else this.camAnim = null;
    }
    if (this.anim) {
      const p = Math.min(1, (now - this.anim.start) / this.anim.dur);
      const e = 1 - (1 - p) ** 3;
      const { cur, from, to } = this;
      for (const i of this.drawSet) {
        cur.x[i] = from.x[i] + (to.x[i] - from.x[i]) * e;
        cur.y[i] = from.y[i] + (to.y[i] - from.y[i]) * e;
        cur.d[i] = from.d[i] + wrapAngle(to.d[i] - from.d[i]) * e;
        cur.tr[i] = from.tr[i] + (to.tr[i] - from.tr[i]) * e;
      }
      const rt = this.layout.rows;
      this.rowsCur = rt.map((r, k) => {
        const f = this.rowsFrom[k];
        if (!f) return r;
        return { ...r, y: f.y + (r.y - f.y) * e, x0: f.x0 + (r.x0 - f.x0) * e, x1: f.x1 + (r.x1 - f.x1) * e };
      });
      if (p >= 1) {
        this.anim = null;
        this.drawSet = this.layout.visible;
        this.rowsCur = rt;
        this.exiting.fill(0);
      } else again = true;
    }
    const t0 = performance.now();
    this.draw();
    const ms = performance.now() - t0;
    this.stats.frames++;
    this.stats.totalMs += ms;
    this.stats.maxMs = Math.max(this.stats.maxMs, ms);
    if (again) this.requestDraw();
  };

  // ------------------------------------------------------------------ drawing

  private draw() {
    const { ctx, tree: t, palette, layout: L } = this;
    const { k, x: tx, y: ty } = this.transform;
    const dpr = this.dpr;
    const W = this.width, H = this.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!W || !H) return;

    const { x: X, y: Y, d: D, tr: TR } = this.cur;
    const set = this.drawSet;
    const pad = 80 / k + 50;
    const vx0 = -tx / k - pad, vy0 = -ty / k - pad, vx1 = (W - tx) / k + pad, vy1 = (H - ty) / k + pad;
    const animating = !!this.anim;
    const dim = this.hasHighlight;
    // grove: trees stand on the ground (trunks, foliage masses, ground tags)
    const grove = L.mode === 'grove';
    const minPx = 0.7 / k;
    /** stands as its own tree (also while a trunk is still growing or shrinking in a transition) */
    const plantAt = (i: number) => grove && (L.plant[i] === 1 || TR[i] > 0.01);
    /** thickness by speakers, but the branch has no speaker data at all */
    const noData = (i: number) => this.widthBy === 'speakers' && t.spkKnown[i] === 0;

    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * tx, dpr * ty);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (L.mode === 'map') {
      this.drawDotMap(vx0, vx1, vy0, vy1, animating);
      return;
    }

    // ---- ground terraces and trunks
    if (grove) {
      this.drawGround(vx0, vx1, vy0, vy1);
      this.drawTrunks(set, vx0, vx1, vy0, vy1);
    }

    // ---- foliage mass of grown crowns: a dark, leafy silhouette around the language tips,
    // drawn behind the branches so the limbs show through it like in a real tree
    if (grove) {
      const byColour = new Map<number, number[]>();
      for (const i of set) {
        if (this.exiting[i] || !L.isTip[i] || t.kind[i] !== KIND_LANGUAGE || plantAt(i)) continue;
        const x = X[i], y = Y[i];
        if (x < vx0 || x > vx1 || y < vy0 || y > vy1) continue;
        const id = palette.colorId[i];
        const b = byColour.get(id);
        if (b) b.push(i);
        else byColour.set(id, [i]);
      }
      for (let layer = 0; layer < 2; layer++) {
        ctx.globalAlpha = (dim ? 0.15 : 1) * (layer === 0 ? 0.8 : 0.5);
        for (const [id, list] of byColour) {
          ctx.fillStyle = layer === 0 ? palette.dark[id] : palette.colors[id];
          ctx.beginPath();
          for (const i of list) this.sprigPath(i, layer, k);
          ctx.fill();
        }
      }
    }

    // ---- branches & trunks, batched by (bark colour, width bucket)
    const buckets = new Map<number, number[]>();
    const pathLinks: number[] = [];
    for (const i of set) {
      if (i === 0 || L.ghost[i]) continue;
      const p = t.parent[i];
      if (plantAt(i)) {
        if (dim && this.onPath[i]) pathLinks.push(i); // trunks are filled shapes (drawTrunks)
        continue;
      }
      const ax = X[p], ay = Y[p];
      const bx = X[i], by = Y[i];
      if ((ax < vx0 && bx < vx0) || (ax > vx1 && bx > vx1) || (ay < vy0 && by < vy0) || (ay > vy1 && by > vy1)) continue;
      if (dim && this.onPath[i]) pathLinks.push(i);
      const px = Math.max(this.drawWidth(i, k) * k, 0.7);
      const wq = Math.min(4095, Math.max(1, Math.round(px * 2)));
      // key: no-data flag | bark colour | width bucket
      const key = (noData(i) ? 1 << 26 : 0) + palette.barkId[i] * 4096 + wq;
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = []));
      b.push(i);
    }
    for (const [key, list] of buckets) {
      const wq = key % 4096;
      const nd = key >= 1 << 26;
      // no speaker data: a pale, dashed hairline, so it doesn't read as "no speakers"
      ctx.globalAlpha = (dim ? 0.2 : wq <= 2 ? 0.75 : 0.95) * (nd ? 0.45 : 1);
      ctx.strokeStyle = palette.barks[((key % (1 << 26)) - wq) / 4096];
      ctx.lineWidth = wq / 2 / k;
      if (nd) ctx.setLineDash([3 / k, 3 / k]);
      ctx.beginPath();
      for (const i of list) this.branchPath(i, false);
      ctx.stroke();
      if (nd) ctx.setLineDash([]);
    }
    if (dim && pathLinks.length) {
      ctx.globalAlpha = 0.4;
      ctx.strokeStyle = HIGHLIGHT;
      for (const i of pathLinks) {
        ctx.lineWidth = Math.max(this.drawWidth(i, k), minPx) + 6 / k;
        ctx.beginPath();
        this.branchPath(i, plantAt(i));
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      for (const i of pathLinks) {
        ctx.strokeStyle = palette.barks[palette.barkId[i]];
        ctx.lineWidth = Math.max(this.drawWidth(i, k), 1.4 / k);
        ctx.beginPath();
        this.branchPath(i, plantAt(i));
        ctx.stroke();
      }
    }

    // ---- foliage: canopies for closed branches, leaves for languages
    const fills = new Map<number, number[]>();
    const rings = new Map<number, number[]>();
    const canopies = new Map<number, number[]>();
    const blossoms: number[] = [];
    const visTips: number[] = [];
    for (const i of set) {
      if (this.exiting[i] || !L.isTip[i] || L.ghost[i]) continue;
      const x = X[i], y = Y[i];
      // blossoms are sized in screen space, so cull them with their on-screen reach
      const reach = t.kind[i] === KIND_LANGUAGE ? (2.2 * bloomPx(t.spk[i])) / k : 0;
      if (x < vx0 - reach || x > vx1 + reach || y < vy0 - reach || y > vy1 + reach) continue;
      visTips.push(i);
      const isLang = t.kind[i] === KIND_LANGUAGE && !plantAt(i);
      if (!isLang) {
        const id = palette.colorId[i];
        let b = canopies.get(id);
        if (!b) canopies.set(id, (b = []));
        b.push(i);
        continue;
      }
      const aes = t.aes[i];
      const hollow = t.spk[i] <= 0 || aes === 6;
      const ck = palette.colorId[i] * 8 + aes;
      const m = hollow ? rings : fills;
      let b = m.get(ck);
      if (!b) m.set(ck, (b = []));
      b.push(i);
      if (!hollow && bloomPx(t.spk[i]) >= 1.5) blossoms.push(i);
    }
    const fade = dim ? 0.28 : 1;
    // canopies: shadow, body, dappled light
    for (let layer = 0; layer < 3; layer++) {
      ctx.globalAlpha = (layer === 2 ? 0.3 : 0.96) * fade;
      for (const [id, list] of canopies) {
        ctx.fillStyle = layer === 0 ? palette.dark[id] : layer === 1 ? palette.colors[id] : palette.light[id];
        ctx.beginPath();
        for (const i of list) this.canopyPath(i, layer, k);
        ctx.fill();
      }
    }
    for (const [ck, list] of fills) {
      const aes = ck % 8;
      ctx.fillStyle = palette.colors[(ck - aes) / 8];
      ctx.globalAlpha = AES_ALPHA[aes] * fade;
      ctx.beginPath();
      for (const i of list) this.foliagePath(i, k);
      ctx.fill();
    }
    ctx.lineWidth = Math.max(0.6, 0.9 / k);
    for (const [ck, list] of rings) {
      const aes = ck % 8;
      ctx.strokeStyle = palette.colors[(ck - aes) / 8];
      ctx.globalAlpha = 0.7 * fade;
      ctx.beginPath();
      for (const i of list) this.foliagePath(i, k);
      ctx.stroke();
    }
    // a bright rim on blossoms, so the big speech communities stand out from the foliage
    if (blossoms.length) {
      ctx.lineWidth = 1.2 / k;
      ctx.globalAlpha = 0.75 * fade;
      const byLight = new Map<number, number[]>();
      for (const i of blossoms) {
        const id = palette.colorId[i];
        const b = byLight.get(id);
        if (b) b.push(i);
        else byLight.set(id, [i]);
      }
      for (const [id, list] of byLight) {
        ctx.strokeStyle = palette.light[id];
        ctx.beginPath();
        for (const i of list) {
          const [cx, cy, r, bl] = this.leafGlyph(i, k);
          if (!bl) continue;
          ctx.moveTo(cx + r, cy);
          ctx.arc(cx, cy, r, 0, TAU);
        }
        ctx.stroke();
      }
    }

    // ---- matched nodes, selection, hover
    ctx.globalAlpha = 1;
    if (dim) {
      for (const i of set) {
        if (!this.onPath[i] || this.exiting[i] || L.ghost[i]) continue;
        const x = X[i], y = Y[i];
        if (x < vx0 || x > vx1 || y < vy0 || y > vy1) continue;
        if (L.isTip[i]) {
          const aes = t.kind[i] === KIND_LANGUAGE ? t.aes[i] : 0;
          ctx.fillStyle = palette.color[i];
          ctx.globalAlpha = Math.max(0.35, AES_ALPHA[aes]);
          ctx.beginPath();
          this.foliagePath(i, k, plantAt(i));
          ctx.fill();
        }
        if (this.isMatch[i]) {
          const [cx, cy, r] = this.ringFor(i, k);
          ctx.globalAlpha = 1;
          ctx.strokeStyle = HIGHLIGHT;
          ctx.lineWidth = 2.2 / k;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, TAU);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }
    for (const [i, color, w] of [
      [this.selected, '#ffffff', 2],
      [this.hover, 'rgba(255,255,255,0.8)', 1.5],
    ] as [number, string, number][]) {
      if (i < 0 || !L.isVisible[i] || this.exiting[i] || L.ghost[i]) continue;
      const [cx, cy, r] = this.ringFor(i, k);
      ctx.strokeStyle = color;
      ctx.lineWidth = w / k;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TAU);
      ctx.stroke();
    }

    // ---- labels (screen space)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.textBaseline = 'middle';
    const occ = this.newOccupancy();
    if (grove) this.drawRowLabels(occ);
    if (animating) return; // labels pop in once motion settles – keeps transitions smooth
    this.drawInternalLabels(occ, vx0, vy0, vx1, vy1);
    this.drawTipLabels(occ, visTips, grove);
  }

  /** world-space ring (centre, radius) around a node for hover / selection / match marks */
  private ringFor(i: number, k: number): [number, number, number] {
    const t = this.tree, { x: X, y: Y, d: D } = this.cur;
    if (!this.layout.isTip[i]) return [X[i], Y[i], Math.max(this.widthOf(i) / 2 + 3 / k, 6 / k)];
    if (this.isLeaf(i)) {
      const [cx, cy, r, bl] = this.leafGlyph(i, k);
      const rr = Math.max(r, 2 / k);
      return [cx, cy, (bl ? 1.08 : 1.45) * rr + 4 / k];
    }
    const r = Math.max(this.tipR(i), 2 / k);
    const off = CANOPY_OFF * r;
    return [X[i] + off * Math.cos(D[i]), Y[i] + off * Math.sin(D[i]), 1.2 * r + 4 / k];
  }

  private drawGround(vx0: number, vx1: number, vy0: number, vy1: number) {
    const ctx = this.ctx;
    const k = this.transform.k;
    for (const row of this.rowsCur) {
      if (row.y + 40 < vy0 || row.y - 20 > vy1) continue;
      const x0 = Math.max(row.x0, vx0), x1 = Math.min(row.x1, vx1);
      if (x1 <= x0) continue;
      const step = Math.max(4, 6 / k);
      // earth band
      const g = ctx.createLinearGradient(0, row.y - 8, 0, row.y + 46);
      g.addColorStop(0, 'rgba(74, 92, 52, 0.55)');
      g.addColorStop(0.25, 'rgba(58, 46, 34, 0.55)');
      g.addColorStop(1, 'rgba(40, 32, 26, 0)');
      ctx.globalAlpha = 1;
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(x0, groundY(row, x0));
      for (let x = x0 + step; x < x1; x += step) ctx.lineTo(x, groundY(row, x));
      ctx.lineTo(x1, groundY(row, x1));
      ctx.lineTo(x1, row.y + 46);
      ctx.lineTo(x0, row.y + 46);
      ctx.closePath();
      ctx.fill();
      // grass line
      ctx.strokeStyle = 'rgba(132, 168, 96, 0.55)';
      ctx.lineWidth = Math.max(1.2, 1.2 / k);
      ctx.beginPath();
      ctx.moveTo(x0, groundY(row, x0));
      for (let x = x0 + step; x < x1; x += step) ctx.lineTo(x, groundY(row, x));
      ctx.stroke();
    }
  }

  /** a map dot's colour: by family (the trees' foliage colour), region or vitality */
  private dotColour(i: number) {
    const t = this.tree;
    if (this.colorBy === 'region') return AREA_SWATCH[t.area[i]] ?? NO_AREA;
    if (this.colorBy === 'vitality') return VITALITY_COLORS[t.aes[i]];
    return this.palette.color[i];
  }

  /**
   * The map: an Equal Earth frame with a graticule and the Natural Earth coastline, then one
   * dot per language (area ∝ speakers on screen, biggest first so small ones stay on top).
   * A search or a selected group lights up its languages and dims the rest.
   */
  private drawDotMap(vx0: number, vx1: number, vy0: number, vy1: number, animating: boolean) {
    const { ctx, tree: t } = this;
    const { k, x: tx, y: ty } = this.transform;
    const { x: X, y: Y } = this.cur;
    this.mapFrame();
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(30, 60, 100, 0.22)';
    ctx.fill(this.framePath!);
    ctx.strokeStyle = 'rgba(120, 160, 210, 0.12)';
    ctx.lineWidth = 1 / k;
    ctx.stroke(this.gratPath!);
    if (this.landPath) {
      ctx.fillStyle = 'rgba(64, 80, 70, 0.55)';
      ctx.fill(this.landPath);
      ctx.strokeStyle = 'rgba(150, 180, 150, 0.35)';
      ctx.lineWidth = 0.8 / k;
      ctx.stroke(this.landPath);
    }
    ctx.strokeStyle = 'rgba(140, 170, 210, 0.3)';
    ctx.lineWidth = 1 / k;
    ctx.stroke(this.framePath!);

    if (!this.dotOrder) {
      const langs: number[] = [];
      for (let i = 0; i < t.n; i++) if (t.kind[i] === KIND_LANGUAGE) langs.push(i);
      langs.sort((a, b) => t.spk[b] - t.spk[a]);
      this.dotOrder = Int32Array.from(langs);
    }
    const dimOthers = this.hasLit;
    const byVitality = this.colorBy === 'vitality';
    const small = new Map<string, number[]>();
    const hollow = new Map<string, number[]>();
    const shown: number[] = [];
    for (const i of this.dotOrder) {
      const px = dotPx(t.spk[i]), r = px / k;
      const x = X[i], y = Y[i];
      if (x + r < vx0 || x - r > vx1 || y + r < vy0 || y - r > vy1) continue;
      const lit = !dimOthers || this.lit[i] === 1;
      const empty = t.spk[i] <= 0 || t.aes[i] === 6;
      // vitality shows as opacity (unless the colour already shows it); dimmed when others are lit
      const a = (empty || byVitality ? 0.85 : Math.max(0.35, AES_ALPHA[t.aes[i]])) * (lit ? 1 : 0.12);
      const col = this.dotColour(i);
      if (lit) shown.push(i);
      if (px >= 5 && !empty) {
        // big speech communities: translucent discs with a rim, so what lies beneath shows through
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.globalAlpha = a * 0.55;
        ctx.fillStyle = col;
        ctx.fill();
        ctx.globalAlpha = a;
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.2 / k;
        ctx.stroke();
        continue;
      }
      const key = `${col}|${a.toFixed(2)}`;
      const m = empty ? hollow : small;
      const b = m.get(key);
      if (b) b.push(i);
      else m.set(key, [i]);
    }
    for (const [m, fill] of [[small, true], [hollow, false]] as const) {
      ctx.lineWidth = 1 / k;
      for (const [key, list] of m) {
        const bar = key.lastIndexOf('|');
        const col = key.slice(0, bar);
        ctx.globalAlpha = +key.slice(bar + 1);
        ctx.beginPath();
        for (const i of list) {
          const r = dotPx(t.spk[i]) / k;
          ctx.moveTo(X[i] + r, Y[i]);
          ctx.arc(X[i], Y[i], r, 0, TAU);
        }
        if (fill) {
          ctx.fillStyle = col;
          ctx.fill();
        } else {
          ctx.strokeStyle = col;
          ctx.stroke();
        }
      }
    }
    // rings: matched languages, then selection and hover
    ctx.globalAlpha = 1;
    const ring = (i: number, color: string, w: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = w / k;
      ctx.beginPath();
      ctx.arc(X[i], Y[i], (dotPx(t.spk[i]) + 3) / k, 0, TAU);
      ctx.stroke();
    };
    for (let i = 0; i < t.n; i++) if (this.isMatch[i] && t.kind[i] === KIND_LANGUAGE) ring(i, HIGHLIGHT, 2);
    if (this.selected >= 0 && t.kind[this.selected] === KIND_LANGUAGE) ring(this.selected, '#ffffff', 2);
    if (this.hover >= 0 && t.kind[this.hover] === KIND_LANGUAGE) ring(this.hover, 'rgba(255,255,255,0.8)', 1.5);

    // ---- labels (screen space)
    const dpr = this.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.textBaseline = 'middle';
    const occ = this.newOccupancy();
    const M = this.layout.map;
    if (M && M.unlocated) {
      const cs = Math.min(16, Math.max(12, 30 * k));
      ctx.font = `italic 600 ${cs}px Georgia, "Iowan Old Style", serif`;
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(196, 214, 164, 0.62)';
      const sx = M.listX * k + tx, sy = (M.listY + 14) * k + ty;
      if (sy > -20 && sy < this.height + 20) {
        ctx.fillText(`No location in Glottolog: ${M.unlocated.toLocaleString('en-US')} languages`, Math.max(12, sx), sy);
      }
    }
    if (animating) return;
    // names of matched or selected groups, at the centre of their languages
    ctx.textAlign = 'center';
    ctx.font = `700 14px ${FONT}`;
    for (let g = 0; g < t.n; g++) {
      if (t.kind[g] === KIND_LANGUAGE || !(this.isMatch[g] || g === this.selected)) continue;
      const sx = X[g] * k + tx, sy = Y[g] * k + ty;
      const w = ctx.measureText(t.name[g]).width;
      occ(sx - w / 2 - 4, sy - 10, sx + w / 2 + 4, sy + 10, true, true);
      this.haloText(t.name[g], sx, sy, HIGHLIGHT);
    }
    // language names, most speakers first: right of the dot, wherever there is room
    ctx.textAlign = 'left';
    const forced = (i: number) => this.isMatch[i] === 1 || i === this.selected || i === this.hover;
    const order = [...shown.filter(forced), ...shown.filter((i) => !forced(i))];
    let placed = 0;
    for (const i of order) {
      const f = forced(i);
      const px = dotPx(t.spk[i]);
      if (!f && px < 6 && k < 1.5) continue;
      if (!f && placed > 220) break;
      const big = px >= 9;
      ctx.font = `${big ? 600 : 400} ${big ? 12 : 11}px ${FONT}`;
      const w = this.textWidth(big ? this.tagW : this.labelW, i, ctx.font);
      const sx = X[i] * k + tx + px + 4, sy = Y[i] * k + ty;
      if (sx > this.width + 50 || sx + w < -50 || sy < -20 || sy > this.height + 20) continue;
      if (!occ(sx - 2, sy - 7, sx + w + 2, sy + 7, true, f)) continue;
      placed++;
      this.haloText(t.name[i], sx, sy, this.isMatch[i] ? HIGHLIGHT : dimOthers && !this.lit[i] ? LABEL_DIM : LABEL);
    }
  }

  /**
   * Trunks as filled, tapering shapes with a flared root; closed families also get a few
   * limbs reaching up into their canopy. Thickness at mid-height = branchWidth(languages).
   */
  private drawTrunks(set: Int32Array, vx0: number, vx1: number, vy0: number, vy1: number) {
    const { ctx, tree: t, palette, layout: L } = this;
    const k = this.transform.k;
    const { x: X, y: Y, tr: TR } = this.cur;
    const dim = this.hasHighlight;
    const byBark = new Map<number, number[]>();
    for (const i of set) {
      if (i === 0 || L.ghost[i] || TR[i] <= 0.5) continue;
      const x = X[i], top = Y[i], base = top + TR[i];
      if (x < vx0 || x > vx1 || base < vy0 || top > vy1) continue;
      const id = palette.barkId[i];
      let b = byBark.get(id);
      if (!b) byBark.set(id, (b = []));
      b.push(i);
    }
    for (const [id, list] of byBark) {
      ctx.fillStyle = ctx.strokeStyle = palette.barks[id];
      // thickness by speakers but no speaker data at all: a pale trunk
      const noData = (i: number) => this.widthBy === 'speakers' && t.spkKnown[i] === 0;
      for (const pass of [0, 1, 2, 3]) {
        // pass 0/1: not on a highlighted path (dimmed when searching), with / without data;
        // pass 2/3: path trunks
        const sel = list.filter((i) => (dim && this.onPath[i] ? 2 : 0) + (noData(i) ? 1 : 0) === pass);
        if (!sel.length) continue;
        ctx.globalAlpha = (dim && pass < 2 ? 0.22 : 1) * (pass % 2 ? 0.4 : 1);
        ctx.beginPath();
        for (const i of sel) {
          const T = TR[i], x = X[i], top = Y[i], base = top + T;
          const w = Math.max(this.drawWidth(i, k), 1 / k);
          const wb = w * 1.35, wt = w * 0.7, flare = Math.min(w * 0.6, T * 0.25);
          const s1 = (hash(i, 3) - 0.5) * 0.16 * T, s2 = (hash(i, 4) - 0.5) * 0.16 * T;
          const lw = (f: number) => wb + (wt - wb) * f;
          ctx.moveTo(x - wb / 2 - flare, base);
          ctx.quadraticCurveTo(x - wb / 2, base, x - wb / 2 + s1 * 0.1, base - flare * 1.4);
          ctx.bezierCurveTo(x + s1 - lw(0.35) / 2, base - T * 0.35, x + s2 - lw(0.7) / 2, base - T * 0.7, x - wt / 2, top);
          ctx.lineTo(x + wt / 2, top);
          ctx.bezierCurveTo(x + s2 + lw(0.7) / 2, base - T * 0.7, x + s1 + lw(0.35) / 2, base - T * 0.35, x + wb / 2 + s1 * 0.1, base - flare * 1.4);
          ctx.quadraticCurveTo(x + wb / 2, base, x + wb / 2 + flare, base);
          ctx.closePath();
        }
        ctx.fill();
        // limbs into closed canopies
        for (const i of sel) {
          if (!L.isTip[i]) continue;
          const R = this.tipR(i);
          if (R * k < 4) continue;
          const x = X[i], top = Y[i] + 1;
          const cy = top - R * CANOPY_OFF;
          ctx.beginPath();
          for (const [dx, dy] of [[-0.55, 0.1], [0.5, 0.0], [0.05, -0.35]]) {
            ctx.moveTo(x, top);
            ctx.quadraticCurveTo(x + dx * R * 0.3, top - R * 0.4, x + dx * R, cy + dy * R);
          }
          ctx.lineWidth = Math.max(0.8 / k, Math.min(0.35 * this.widthOf(i), 0.12 * R));
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  /** region names, under the left end of each terrace (they reserve their space first) */
  private drawRowLabels(occ: ReturnType<TreeRenderer['newOccupancy']>) {
    const ctx = this.ctx;
    const { k, x: tx, y: ty } = this.transform;
    const size = Math.min(20, Math.max(13, 26 * k));
    ctx.font = `italic 600 ${size}px Georgia, "Iowan Old Style", serif`;
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(196, 214, 164, 0.62)';
    for (const row of this.rowsCur) {
      if (!row.label) continue; // continuation of a wrapped terrace
      const sx = Math.max(12, row.x0 * k + tx + 4);
      const sy = row.y * k + ty + 16 + size * 1.2;
      if (sy < -20 || sy > this.height + 20 || row.x1 * k + tx < 0 || sx > this.width) continue;
      const w = ctx.measureText(row.label).width;
      occ(sx - 4, sy - size / 2 - 2, sx + w + 4, sy + size / 2 + 2, true, true);
      ctx.fillText(row.label, sx, sy);
    }
  }

  /** organic branch: leaves the parent along its growth direction, arrives along the child's */
  private branchPath(i: number, trunk: boolean) {
    const ctx = this.ctx;
    const t = this.tree;
    const { x: X, y: Y, d: D, tr: TR } = this.cur;
    const p = t.parent[i];
    const bx = X[i], by = Y[i];
    if (trunk) {
      // trunk with a gentle sway
      const T = TR[i];
      const s1 = (hash(i, 3) - 0.5) * 0.16 * T, s2 = (hash(i, 4) - 0.5) * 0.16 * T;
      ctx.moveTo(bx, by + T);
      ctx.bezierCurveTo(bx + s1, by + T * 0.66, bx + s2, by + T * 0.33, bx, by);
      return;
    }
    const ax = X[p], ay = Y[p];
    const len = Math.hypot(bx - ax, by - ay);
    const h = len * 0.5;
    const dp = p === 0 ? D[i] : D[p];
    const dc = D[i];
    ctx.moveTo(ax, ay);
    ctx.bezierCurveTo(ax + h * Math.cos(dp), ay + h * Math.sin(dp), bx - h * 0.6 * Math.cos(dc), by - h * 0.6 * Math.sin(dc), bx, by);
  }

  /** the glyph at a tip: a leaf for a language (area ∝ speakers), a canopy for a closed branch */
  private foliagePath(i: number, k: number, asTree = false) {
    if (this.tree.kind[i] !== KIND_LANGUAGE || asTree) return this.canopyPath(i, 1, k);
    const ctx = this.ctx;
    const { x: X, y: Y, d: D } = this.cur;
    const [bcx, bcy, br, blossom] = this.leafGlyph(i, k);
    if (blossom) {
      ctx.moveTo(bcx + br, bcy);
      ctx.arc(bcx, bcy, br, 0, TAU);
      return;
    }
    const x = X[i], y = Y[i], a = D[i];
    const r = Math.max(leafRadius(this.tree.spk[i]), 1.1 / k);
    const ca = Math.cos(a), sa = Math.sin(a);
    const L = 2.4 * r, Wd = 1.05 * r;
    const mx = x + ca * L * 0.5, my = y + sa * L * 0.5;
    const nx = -sa * Wd, ny = ca * Wd;
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(mx + nx, my + ny, x + ca * L, y + sa * L);
    ctx.quadraticCurveTo(mx - nx, my - ny, x, y);
  }

  /**
   * The small leafy cluster around a language's leaf in a grown crown (decoration that turns
   * the twigs into foliage; its size follows the leaf). layer 0 = shade, 1 = lit lobes.
   */
  private sprigPath(i: number, layer: number, k: number) {
    const ctx = this.ctx;
    const { x: X, y: Y, d: D } = this.cur;
    const space = this.layout.space[i];
    // close up: follows the leaf; zoomed out: grows (up to its neighbours) into a shared canopy
    const R = Math.max(Math.min(2.2 * leafRadius(this.tree.spk[i]) + 4, 0.7 * space + 2.5, 22), Math.min(4.5 / k, 1.6 * space + 3));
    if (R * k < 0.8) return;
    const a = D[i];
    const cx = X[i] + Math.cos(a) * R * 0.6, cy = Y[i] + Math.sin(a) * R * 0.6;
    const s = layer === 0 ? 1 : 0.72;
    const ox = layer === 0 ? 0 : -R * 0.08, oy = layer === 0 ? 0 : -R * 0.12;
    if (R * k < 5) {
      ctx.moveTo(cx + ox + R * s, cy + oy);
      ctx.arc(cx + ox, cy + oy, R * s, 0, TAU);
      return;
    }
    const lobe = (bx: number, by: number, br: number) => {
      ctx.moveTo(bx + ox + br * s, by + oy);
      ctx.arc(bx + ox, by + oy, br * s, 0, TAU);
    };
    lobe(cx, cy, 0.55 * R);
    for (let j = 0; j < 5; j++) {
      const th = a + (j / 5) * TAU + hash(i, 90 + j) * 0.9;
      lobe(cx + Math.cos(th) * R * 0.5, cy + Math.sin(th) * R * 0.45, (0.36 + 0.1 * hash(i, 95 + j)) * R);
    }
  }

  /**
   * A cloud-like canopy of overlapping, seeded blobs: a domed crown that is wider than tall.
   * layer 0 = shadow (offset down), 1 = body, 2 = sunlit highlights (upper left).
   */
  private canopyPath(i: number, layer: number, k: number) {
    const ctx = this.ctx;
    const { x: X, y: Y, d: D } = this.cur;
    const R = Math.max(this.tipR(i), 2.2 / k);
    const a = D[i];
    const cx = X[i] + Math.cos(a) * R * CANOPY_OFF, cy = Y[i] + Math.sin(a) * R * CANOPY_OFF;
    const px = R * k;
    if (px < 5) {
      // tiny on screen: a single round crown
      if (layer === 2) return;
      const rr = R * (layer === 0 ? 1.03 : 0.94);
      const ox = layer === 0 ? R * 0.05 : -R * 0.02, oy = layer === 0 ? R * 0.1 : -R * 0.03;
      ctx.moveTo(cx + ox + rr, cy + oy);
      ctx.arc(cx + ox, cy + oy, rr, 0, TAU);
      return;
    }
    // Lobes: a core, an inner ring and a bumpy outer ring, spread over a wide dome.
    const inner = px < 16 ? 5 : 7;
    const outer = px < 16 ? 7 : 14;
    const blob = (bx: number, by: number, br: number, th: number) => {
      let ox = 0, oy = 0, s = 1;
      if (layer === 0) { ox = R * 0.03; oy = R * 0.07; s = 1.03; }
      else if (layer === 1) { ox = -R * 0.02; oy = -R * 0.03; s = 0.95; }
      else {
        // dappled light: small spots on the upper-left side only
        if (Math.sin(th) > -0.15 || Math.cos(th) > 0.45) return;
        ox = -br * 0.3; oy = -br * 0.35; s = 0.34;
      }
      const r = br * s;
      ctx.moveTo(bx + ox + r, by + oy);
      ctx.arc(bx + ox, by + oy, r, 0, TAU);
    };
    if (layer !== 2) blob(cx, cy, 0.56 * R, 0);
    for (let j = 0; j < inner; j++) {
      const th = (j / inner) * TAU + hash(i, 30 + j) * 0.8;
      const d = R * (0.36 + 0.12 * hash(i, 40 + j));
      blob(cx + Math.cos(th) * d * 1.25, cy + Math.sin(th) * d * 0.8, (0.34 + 0.1 * hash(i, 50 + j)) * R, th);
    }
    for (let j = 0; j < outer; j++) {
      const th = (j / outer) * TAU + hash(i, 60 + j) * 0.5;
      const d = R * (0.7 + 0.1 * hash(i, 70 + j));
      blob(cx + Math.cos(th) * d * 1.22, cy + Math.sin(th) * d * 0.78, (0.2 + 0.09 * hash(i, 80 + j)) * R, th);
    }
  }

  private textWidth(cache: Float32Array, i: number, font: string): number {
    let w = cache[i];
    if (w < 0) {
      this.ctx.font = font;
      w = cache[i] = this.ctx.measureText(this.tree.name[i]).width;
    }
    return w;
  }

  private newOccupancy() {
    const cell = 10;
    const gw = Math.ceil(this.width / cell) + 1, gh = Math.ceil(this.height / cell) + 1;
    const occ = new Uint8Array(gw * gh);
    const test = (x0: number, y0: number, x1: number, y1: number, mark: boolean, force: boolean) => {
      const gx0 = Math.max(0, Math.floor(x0 / cell)), gx1 = Math.min(gw - 1, Math.floor(x1 / cell));
      const gy0 = Math.max(0, Math.floor(y0 / cell)), gy1 = Math.min(gh - 1, Math.floor(y1 / cell));
      if (!force) for (let gy = gy0; gy <= gy1; gy++) for (let gx = gx0; gx <= gx1; gx++) if (occ[gy * gw + gx]) return false;
      if (mark) for (let gy = gy0; gy <= gy1; gy++) for (let gx = gx0; gx <= gx1; gx++) occ[gy * gw + gx] = 1;
      return true;
    };
    return test;
  }

  /**
   * Language names run along their leaf, outwards; closed branches are named horizontally
   * above their canopy. Everything goes through the occupancy grid (rotated labels use their
   * bounding box), important ones first.
   */
  private drawTipLabels(occ: ReturnType<TreeRenderer['newOccupancy']>, tips: number[], grove: boolean) {
    const { ctx, tree: t, layout: L } = this;
    const { k, x: tx, y: ty } = this.transform;
    const { x: X, y: Y, d: D } = this.cur;
    const dim = this.hasHighlight;
    const forcedOf = (i: number) => this.onPath[i] === 1 || i === this.selected || i === this.hover;
    // a big blossom earns its name even where the branch has no room for one
    const blooming = (i: number) => t.kind[i] === KIND_LANGUAGE && bloomPx(t.spk[i]) >= 7 && bloomPx(t.spk[i]) / k > leafRadius(t.spk[i]);
    const order = tips
      // standing trees are named on their ground tag; others need room unless forced
      .filter((i) => !(grove && L.plant[i]) && (forcedOf(i) || L.space[i] * k >= 10.4 || blooming(i)))
      .sort((a, b) => +forcedOf(b) - +forcedOf(a) || t.spk[b] - t.spk[a]);
    let drawn = 0;
    for (const i of order) {
      const forced = forcedOf(i);
      const isLang = t.kind[i] === KIND_LANGUAGE;
      const size = isLang ? 11 : 12;
      if (!forced && L.space[i] * k < size * 0.95 && !blooming(i)) continue;
      if (drawn > 1500) break;
      const a = D[i];
      const r = this.tipR(i);
      ctx.font = `${isLang ? 400 : 600} ${size}px ${FONT}`;
      const w = this.textWidth(isLang ? this.labelW : this.tagW, i, ctx.font);
      const fill = dim && !this.onPath[i] ? LABEL_DIM : this.isMatch[i] ? HIGHLIGHT : LABEL;
      if (!isLang) {
        // horizontal, just above the canopy
        const cx = (X[i] + Math.cos(a) * r * CANOPY_OFF) * k + tx;
        const top = (Y[i] + Math.sin(a) * r * CANOPY_OFF - r) * k + ty - 9;
        if (!occ(cx - w / 2 - 3, top - 8, cx + w / 2 + 3, top + 8, true, forced)) continue;
        drawn++;
        ctx.textAlign = 'center';
        this.haloText(t.name[i], cx, top, fill);
        continue;
      }
      const off = Math.max(2, 2.4 * r * k, 2.15 * bloomPx(t.spk[i])) + 4;
      const sx = X[i] * k + tx, sy = Y[i] * k + ty;
      const ca = Math.cos(a), sa = Math.sin(a);
      // bounding box of the rotated label
      const x0 = sx + ca * off, y0 = sy + sa * off, x1 = sx + ca * (off + w), y1 = sy + sa * (off + w);
      const hw = size * 0.55;
      if (!occ(Math.min(x0, x1) - hw * Math.abs(sa), Math.min(y0, y1) - hw * Math.abs(ca), Math.max(x0, x1) + hw * Math.abs(sa), Math.max(y0, y1) + hw * Math.abs(ca), true, forced)) continue;
      drawn++;
      const left = ca < 0;
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(left ? a + Math.PI : a);
      ctx.textAlign = left ? 'right' : 'left';
      this.haloText(t.name[i], left ? -off : off, 0, fill);
      ctx.restore();
    }
  }

  private haloText(s: string, x: number, y: number, fill: string) {
    const ctx = this.ctx;
    ctx.lineWidth = 3;
    ctx.strokeStyle = BG;
    ctx.globalAlpha = 0.7;
    ctx.strokeText(s, x, y);
    ctx.globalAlpha = 1;
    ctx.fillStyle = fill;
    ctx.fillText(s, x, y);
  }

  /** internal branch names (horizontal, above the fork) and the grove's ground tags */
  private drawInternalLabels(occ: ReturnType<TreeRenderer['newOccupancy']>, vx0: number, vy0: number, vx1: number, vy1: number) {
    const { ctx, tree: t, layout: L } = this;
    const { k, x: tx, y: ty } = this.transform;
    const { x: X, y: Y, tr: TR } = this.cur;
    const dim = this.hasHighlight;
    const grove = L.mode === 'grove';
    const font = `600 11.5px ${FONT}`;
    const tagFont = `600 12.5px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    let placed = 0;
    const isForced = (i: number) => this.isMatch[i] === 1 || i === this.selected || i === this.hover;
    for (let pass = 0; pass < 2; pass++)
    for (const i of this.internalByPriority) {
      const forced = isForced(i);
      if ((pass === 0) !== forced) continue;
      if (!L.isVisible[i]) continue;
      const tag = grove && L.plant[i] === 1;
      // ground tag sits under the trunk; other labels just above their fork
      const wx = X[i], wy = tag ? Y[i] + TR[i] : Y[i];
      if (wx < vx0 || wx > vx1 || wy < vy0 || wy > vy1) continue;
      // by number of languages whatever the thickness shows, so low-speaker subgroups keep their names
      if (!tag && !forced && !this.onPath[i] && branchWidth(t.nLang[i]) * k < 1.8) continue;
      const w = this.textWidth(tag ? this.tagW : this.labelW, i, tag ? tagFont : font) + 8;
      const sx = wx * k + tx;
      const sy = tag ? wy * k + ty + 16 : wy * k + ty - 10;
      if (!occ(sx - w / 2, sy - 8, sx + w / 2, sy + 8, true, forced)) continue;
      ctx.font = tag ? tagFont : font;
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = BG;
      ctx.globalAlpha = 0.8;
      ctx.strokeText(t.name[i], sx, sy);
      ctx.globalAlpha = 1;
      ctx.fillStyle = dim && !this.onPath[i] ? LABEL_DIM : this.onPath[i] && dim ? HIGHLIGHT : tag ? 'rgba(236, 228, 206, 0.95)' : LABEL;
      ctx.fillText(t.name[i], sx, sy);
      if (++placed > 500) break;
    }
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('click', this.onCanvasClick);
    this.sel.on('.zoom', null);
  }
}
