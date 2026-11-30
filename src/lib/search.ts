import type { Tree } from './tree';

export interface Match {
  idx: number;
  score: number;
}
export interface TermResult {
  term: string;
  matches: Match[];
}
/** A search term after the user's choice among alternatives is applied. */
export interface Resolved {
  term: string;
  idx: number; // -1 = no match
  alternatives: number[];
}

export const normalize = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[’'`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const stripSuffix = (s: string) => s.replace(/\s+(languages?|family|branch|group)$/, '');

export interface SearchIndex {
  name: string[];
  alt: string[];
  iso: string[];
  id: string[];
  bonus: Float64Array;
}

export function buildIndex(t: Tree): SearchIndex {
  const bonus = new Float64Array(t.n);
  for (let i = 0; i < t.n; i++) {
    // prominence: speakers for languages, diversity for groups
    bonus[i] = t.kind[i] === 3 ? Math.log10(t.spk[i] + 1) * 8 : Math.log10(t.nLang[i] + 1) * 10 + Math.log10(t.spk[i] + 1) * 3;
  }
  return {
    name: t.name.map((s) => stripSuffix(normalize(s))),
    alt: t.alt.map((s) => (s ? stripSuffix(normalize(s)) : '')),
    iso: t.iso.map((s) => s.toLowerCase()),
    id: t.id,
    bonus,
  };
}

/** "French, Japanese; ewe" -> ["French", "Japanese", "ewe"] */
export function splitTerms(q: string): string[] {
  return q
    .split(/[,;|\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function textScore(hay: string, q: string): number {
  if (!hay) return 0;
  if (hay === q) return 500;
  if (hay.startsWith(q)) return 220 - Math.min(60, hay.length - q.length);
  const at = hay.indexOf(q);
  if (at < 0) return 0;
  // word-start match ("chinese" in "mandarin chinese") beats a mid-word substring
  return hay[at - 1] === ' ' ? 140 : 50;
}

export function searchTerm(ix: SearchIndex, term: string, limit = 8): Match[] {
  const raw = term.trim().toLowerCase();
  const q = stripSuffix(normalize(term));
  if (!q) return [];
  const out: Match[] = [];
  const isCode = /^[a-z]{4}\d{4}$/.test(raw);
  const isIso = /^[a-z]{3}$/.test(raw);
  for (let i = 1; i < ix.name.length; i++) {
    let s = 0;
    if (isCode && ix.id[i] === raw) s = 1000;
    else {
      s = Math.max(textScore(ix.name[i], q), textScore(ix.alt[i], q) * 0.92);
      if (isIso && ix.iso[i] === raw) s = Math.max(s, 420);
      if (q.length < 3 && s < 500) s = 0; // 1–2 letter fragments only match exactly
    }
    if (s > 0) out.push({ idx: i, score: s + ix.bonus[i] });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

export function search(ix: SearchIndex, q: string, limit = 8): TermResult[] {
  return splitTerms(q).map((term) => ({ term, matches: searchTerm(ix, term, limit) }));
}
