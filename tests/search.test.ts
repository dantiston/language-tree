import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTree, ancestors } from '../src/lib/tree.ts';
import type { RawTree } from '../src/lib/tree.ts';
import { buildIndex, search, splitTerms, searchTerm } from '../src/lib/search.ts';
import { computeLayout, nodeWidth, canopyRadii, projectRel, relLon, MAP_LON0 } from '../src/lib/layout.ts';

const raw: RawTree = JSON.parse(fs.readFileSync(new URL('../public/data/tree.json', import.meta.url), 'utf8'));
const t = buildTree(raw);
const ix = buildIndex(t);
const best = (q: string) => t.id[searchTerm(ix, q)[0]?.idx ?? 0];

test('tree invariants', () => {
  assert.equal(t.parent[0], -1);
  for (let i = 1; i < t.n; i++) {
    assert.ok(t.parent[i] < i, 'preorder: parent before child');
    assert.ok(t.end[i] <= t.end[t.parent[i]], 'child subtree nested in parent');
  }
  assert.ok(raw.meta.counts.languages > 7000);
  // language counts aggregate
  let leaves = 0;
  for (let i = 0; i < t.n; i++) if (t.kind[i] === 3) leaves++;
  assert.equal(t.nLang[0], leaves);
});

test('splitTerms handles commas, semicolons and spaces', () => {
  assert.deepEqual(splitTerms(' French,Japanese ; Ewe,, '), ['French', 'Japanese', 'Ewe']);
});

test('common names resolve to the expected languoids', () => {
  assert.equal(best('French'), 'stan1290');
  assert.equal(best('Japanese'), 'nucl1643');
  assert.equal(best('English'), 'stan1293');
  assert.equal(best('Indo-European'), 'indo1319');
  assert.equal(best('stan1290'), 'stan1290'); // glottocode
  assert.equal(best('fra'), 'stan1290'); // ISO 639-3
  assert.equal(best('Mandarin'), 'mand1415');
  assert.equal(best('Romance languages'), 'roma1334');
});

test('multi search returns one result per term with paths from the root', () => {
  const res = search(ix, 'French,Japanese');
  assert.equal(res.length, 2);
  const fr = res[0].matches[0].idx;
  const ja = res[1].matches[0].idx;
  assert.equal(t.name[ancestors(t, fr)[1]], 'Indo-European');
  assert.equal(t.name[ancestors(t, ja)[1]], 'Japonic');
});

for (const mode of ['grove', 'wheel'] as const) {
  test(`${mode} layout: default shows only top-level groups; expanding reveals everything`, () => {
    const ex = new Uint8Array(t.n);
    const l0 = computeLayout(t, ex, mode);
    const top = t.childStart[1] - t.childStart[0];
    assert.equal(l0.visible.length, 1 + top);
    assert.ok(top > 150 && top < 300, `~200 families, got ${top}`);
    ex.fill(1);
    const all = computeLayout(t, ex, mode);
    assert.equal(all.visible.length, t.n);
    for (const i of all.visible) assert.ok(Number.isFinite(all.x[i]) && Number.isFinite(all.y[i]) && Number.isFinite(all.dir[i]));
    const b = all.bounds;
    assert.ok(b.x1 > b.x0 && b.y1 > b.y0);
  });
}

test('grove portrait: terraces stack and wrap into a taller scene', () => {
  const ex = new Uint8Array(t.n);
  const wide = computeLayout(t, ex, 'grove');
  const tall = computeLayout(t, ex, 'grove', { portrait: true });
  const aspect = (b: { x0: number; x1: number; y0: number; y1: number }) => (b.x1 - b.x0) / (b.y1 - b.y0);
  assert.ok(aspect(tall.bounds) < aspect(wide.bounds) / 2, 'portrait scene is much less wide');
  assert.ok(tall.rows.length > wide.rows.length, 'long terraces wrap');
  assert.equal(tall.visible.length, wide.visible.length);
});

test('map: every language is a dot at its own location, groups are not drawn', () => {
  const L = computeLayout(t, new Uint8Array(t.n), 'map');
  assert.equal(L.visible.length, t.n, 'everything is on the map, whatever is expanded');
  let langs = 0;
  for (let i = 0; i < t.n; i++) {
    if (t.kind[i] === 3) { langs++; assert.ok(L.isTip[i] && !L.ghost[i]); }
    else assert.ok(L.ghost[i] && !L.isTip[i]);
    assert.ok(Number.isFinite(L.x[i]) && Number.isFinite(L.y[i]));
  }
  assert.equal(L.map!.located + L.map!.unlocated, langs);
  assert.ok(L.map!.located > 0.9 * langs, `most languages have a location (${L.map!.located}/${langs})`);
  const at = (id: string) => { const i = t.byId.get(id)!; return [L.x[i], L.y[i]]; };
  const [frX, frY] = at('stan1290'), [jaX, jaY] = at('nucl1643'), [quX, quY] = at('cusc1236');
  assert.ok(jaX > frX && quX < frX, 'Japanese east of French, Cusco Quechua west');
  assert.ok(quY > frY && jaY > frY, 'Cusco is south of France; Japan is too (north is up)');
  // unlocated languages are lined up below the map
  for (let i = 0; i < t.n; i++) if (t.kind[i] === 3 && !Number.isFinite(t.lat[i])) assert.ok(L.y[i] > L.map!.listY);
});

test('equal-area map projection keeps the world in proportion', () => {
  const [x180] = projectRel(180, 0), [, yN] = projectRel(0, 90);
  assert.ok(Math.abs(x180 / -yN - 2.0543) < 0.01, 'Equal Earth aspect ratio ≈ 2.05');
  assert.ok(relLon(MAP_LON0) === 0 && relLon(MAP_LON0 + 180) === 180);
});

test('grove: thickness by speakers or by languages, canopies show the other', () => {
  const ie = t.byId.get('indo1319')!, ac = t.byId.get('atla1278')!;
  // Indo-European has far more speakers, Atlantic-Congo far more languages
  assert.ok(nodeWidth(t, ie, 'speakers') > 2 * nodeWidth(t, ac, 'speakers'));
  assert.ok(nodeWidth(t, ac, 'languages') > nodeWidth(t, ie, 'languages'));
  assert.ok(canopyRadii(t, 'speakers')[ac] > canopyRadii(t, 'speakers')[ie], 'canopy by languages');
  // Leonardo's rule: cross-sections (width − floor)² add up at a fork, like the speaker counts
  const kids = t.childList.subarray(t.childStart[ie], t.childStart[ie + 1]);
  const area = (i: number) => (nodeWidth(t, i, 'speakers') - 0.5) ** 2;
  const sum = [...kids].reduce((s, c) => s + area(c), 0);
  assert.ok(Math.abs(sum - area(ie)) / area(ie) < 1e-9);
  const ex = new Uint8Array(t.n);
  const a = computeLayout(t, ex, 'grove', { widthBy: 'speakers' });
  const b = computeLayout(t, ex, 'grove', { widthBy: 'languages' });
  assert.equal(a.visible.length, b.visible.length);
  // Indo-European's canopy counts its many speakers by languages-thickness only: smaller by speakers
  assert.ok(a.trunk[ie] < b.trunk[ie], 'saplings re-size with the encoding');
});

test('wheel: rotation turns every node about the centre', () => {
  const ex = new Uint8Array(t.n).fill(1);
  const a = computeLayout(t, ex, 'wheel');
  const b = computeLayout(t, ex, 'wheel', { rotation: 1 });
  for (const i of [5, 500, 5000, 12000]) {
    assert.ok(Math.abs(Math.hypot(a.x[i], a.y[i]) - Math.hypot(b.x[i], b.y[i])) < 1e-6);
    const turn = Math.atan2(b.y[i], b.x[i]) - Math.atan2(a.y[i], a.x[i]);
    assert.ok(Math.abs(Math.sin(turn) - Math.sin(1)) < 1e-6 && Math.abs(Math.cos(turn) - Math.cos(1)) < 1e-6);
  }
});

test('grove: trees stand on the ground and grow upwards', () => {
  const ex = new Uint8Array(t.n).fill(1);
  const L = computeLayout(t, ex, 'grove');
  assert.ok(L.rows.length >= 6, 'one terrace per macroarea plus isolates');
  for (let c = t.childStart[0]; c < t.childStart[1]; c++) {
    const f = t.childList[c];
    assert.ok(L.trunk[f] > 0, 'every family has a trunk');
    // every node of the tree is above (smaller y than) the base of its trunk
    const base = L.y[f] + L.trunk[f];
    for (let i = f; i < t.end[f]; i++) assert.ok(L.y[i] <= base + 1e-6);
  }
});
