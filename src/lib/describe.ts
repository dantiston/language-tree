import type { Tree } from './tree';
import { FLAG_ISOLATES, FLAG_PSEUDO, KIND_FAMILY, KIND_LANGUAGE, KIND_SUBGROUP } from './tree';

export function kindLabel(t: Tree, i: number): string {
  if (i === 0) return 'All languages';
  if (t.flag[i] & FLAG_ISOLATES) return 'Language isolates';
  const isolate = t.parent[i] >= 0 && t.flag[t.parent[i]] & FLAG_ISOLATES;
  switch (t.kind[i]) {
    case KIND_FAMILY:
      return t.flag[i] & FLAG_PSEUDO ? 'Non-genealogical group' : 'Language family';
    case KIND_SUBGROUP:
      return 'Subgroup';
    case KIND_LANGUAGE:
      return isolate ? 'Language isolate' : 'Language';
    default:
      return 'Group';
  }
}

export function familyName(t: Tree, i: number): string {
  if (i <= 0) return '';
  const top = t.top[i];
  return top === i ? '' : t.name[top];
}

/**
 * Shareable state in the URL hash: #q=French,Japanese&sel=stan1290&mode=map&color=vitality
 * (width=languages: branch thickness by number of languages instead of speakers)
 */
export interface HashState {
  q: string;
  sel: string;
  mode: string;
  width: string;
  color: string;
}
export function readHash(): HashState {
  const p = new URLSearchParams(location.hash.slice(1));
  return { q: p.get('q') || '', sel: p.get('sel') || '', mode: p.get('mode') || '', width: p.get('width') || '', color: p.get('color') || '' };
}
export function writeHash(s: HashState) {
  const p = new URLSearchParams();
  if (s.q) p.set('q', s.q);
  if (s.sel) p.set('sel', s.sel);
  if (s.mode && s.mode !== 'grove') p.set('mode', s.mode);
  if (s.width && s.width !== 'speakers') p.set('width', s.width);
  if (s.color && s.color !== 'family') p.set('color', s.color);
  const h = p.toString().replace(/%2C/gi, ',');
  history.replaceState(null, '', h ? `#${h}` : location.pathname + location.search);
}
