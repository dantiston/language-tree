import type { Tree } from './tree';
import { FLAG_ISOLATES, FLAG_PSEUDO } from './tree';

// Foliage hue bands per macroarea (index matches meta.areas); families inside an area are
// spread across its band, alternating lightness so neighbouring trees stay distinguishable.
//   Africa – amber autumn · Eurasia – crimson maple · Papunesia – rainforest greens
//   Australia – eucalyptus gold/olive · North America – sea-green/teal · South America – jacaranda violet
export const AREA_BANDS: [number, number][] = [
  [22, 42],
  [342, 366],
  [92, 148],
  [48, 70],
  [158, 192],
  [268, 308],
  [0, 0],
];
export const AREA_SWATCH = AREA_BANDS.map(([a, b]) => `hsl(${((a + b) / 2) % 360} 66% 60%)`);

export interface Palette {
  /** foliage colour per node */
  color: string[];
  colorId: Int32Array;
  colors: string[];
  /** shadow and highlight shades of each foliage colour (same index as colors) */
  dark: string[];
  light: string[];
  /** bark (branch) colour per node */
  barkId: Int32Array;
  barks: string[];
}

const BARK_HUE = 28;
function barkFor(hue: number, grey: boolean) {
  if (grey) return 'hsl(220 7% 50%)';
  // mostly wood-brown, tinted a little towards the foliage hue
  let d = ((hue - BARK_HUE + 540) % 360) - 180;
  const h = (BARK_HUE + 0.22 * d + 360) % 360;
  return `hsl(${h.toFixed(0)} 26% 50%)`;
}

export function buildPalette(t: Tree): Palette {
  const topHue = new Map<number, [number, number, number]>();
  const byArea = new Map<number, number[]>();
  for (let i = 1; i < t.n; i++) {
    if (t.parent[i] !== 0) continue;
    if (t.flag[i] & (FLAG_PSEUDO | FLAG_ISOLATES)) continue;
    const a = t.area[i];
    if (!byArea.has(a)) byArea.set(a, []);
    byArea.get(a)!.push(i);
  }
  for (const [a, fams] of byArea) {
    const [h0, h1] = AREA_BANDS[a] ?? [0, 0];
    fams.forEach((f, k) => {
      const frac = fams.length > 1 ? k / (fams.length - 1) : 0.5;
      const h = (h0 + (h1 - h0) * frac) % 360;
      // natural foliage: moderately saturated, alternating shades between neighbours
      const big = t.nLang[f] > 40;
      const l = big ? 50 : k % 2 ? 44 : 56;
      const s = a === 6 ? 0 : big ? 56 : 46;
      topHue.set(f, [h, s, l]);
    });
  }
  const colors: string[] = [], barks: string[] = [], dark: string[] = [], light: string[] = [];
  const cIdx = new Map<string, number>(), bIdx = new Map<string, number>();
  const color: string[] = new Array(t.n);
  const colorId = new Int32Array(t.n);
  const barkId = new Int32Array(t.n);
  const intern = (m: Map<string, number>, list: string[], c: string) => {
    let id = m.get(c);
    if (id === undefined) {
      id = list.length;
      list.push(c);
      m.set(c, id);
    }
    return id;
  };
  for (let i = 0; i < t.n; i++) {
    let h = 40, s = 30, l = 70, grey = false;
    if (i > 0) {
      const top = t.top[i];
      if (t.flag[top] & FLAG_ISOLATES) {
        // isolates keep their macroarea's foliage, softened
        const [h0, h1] = AREA_BANDS[t.area[i]] ?? [0, 0];
        h = ((h0 + h1) / 2) % 360;
        s = t.area[i] === 6 ? 0 : 42;
        l = 66;
        grey = i === top;
        if (i === top) { h = 45; s = 25; l = 74; }
      } else if (t.flag[top] & FLAG_PSEUDO) {
        h = 215; s = 10; l = 66; grey = true;
      } else {
        const c = topHue.get(top);
        if (c) [h, s, l] = c;
        else { s = 0; grey = true; }
      }
    }
    const c = `hsl(${h.toFixed(0)} ${s}% ${l}%)`;
    color[i] = c;
    const before = colors.length;
    colorId[i] = intern(cIdx, colors, c);
    if (colors.length > before) {
      dark.push(`hsl(${((h + 8) % 360).toFixed(0)} ${Math.max(0, s - 6)}% ${Math.max(16, l - 20)}%)`);
      light.push(`hsl(${((h + 352) % 360).toFixed(0)} ${Math.min(80, s + 8)}% ${Math.min(85, l + 16)}%)`);
    }
    barkId[i] = intern(bIdx, barks, barkFor(h, grey));
  }
  return { color, colorId, colors, dark, light, barkId, barks };
}

// Endangerment (Glottolog AES): 1 not endangered … 5 nearly extinct, 6 extinct
export const AES_LABELS = ['Unknown', 'Not endangered', 'Threatened', 'Shifting', 'Moribund', 'Nearly extinct', 'Extinct'];
/** fill opacity of a leaf by endangerment level */
export const AES_ALPHA = [0.85, 0.95, 0.8, 0.62, 0.45, 0.3, 0];
/** map dots coloured by vitality: unknown grey, safe green → nearly extinct red, extinct dark grey */
export const VITALITY_COLORS = ['#8a93a6', '#5fc97e', '#b7d35a', '#f0c34e', '#f08a4b', '#e0525a', '#6b7080'];
/** map dots coloured by region, for groups without a macroarea */
export const NO_AREA = '#8a93a6';
