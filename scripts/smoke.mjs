#!/usr/bin/env node
// Browser smoke test: loads the built site, exercises the main views, saves screenshots
// and reports console errors and rendering performance.
//
//   npm run build && npx vite preview --port 4173 &
//   node scripts/smoke.mjs http://localhost:4173/ ./screenshots
//
// Uses an installed Google Chrome (playwright-core, channel "chrome").

import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const url = process.argv[2] || 'http://localhost:4173/';
const out = process.argv[3] || 'screenshots';
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));

const shot = (name) => page.screenshot({ path: path.join(out, `${name}.png`) });
const settle = () => page.waitForTimeout(1100);

/** Pan with the real mouse for 60 steps and report the renderer's own draw times. */
async function panFps() {
  await page.evaluate(() => Object.assign(window.__languageTree.stats, { frames: 0, totalMs: 0, maxMs: 0 }));
  await page.mouse.move(700, 450);
  await page.mouse.down();
  for (let k = 0; k < 60; k++) await page.mouse.move(700 + k * 4, 450 + k * 2);
  await page.mouse.up();
  await page.waitForTimeout(100);
  const s = await page.evaluate(() => window.__languageTree.stats);
  return { frames: s.frames, avgDrawMs: (s.totalMs / Math.max(1, s.frames)).toFixed(2), maxDrawMs: s.maxMs.toFixed(2) };
}

const t0 = Date.now();
await page.goto(url);
await page.waitForSelector('.toolbar');
console.log(`loaded in ${Date.now() - t0}ms`);
await settle();
await shot('1-default');
console.log('default view pan frame ms', await panFps());

await page.goto(`${url}#q=French,Japanese`);
await page.reload();
await page.waitForSelector('.chip');
await settle();
await shot('2-search-french-japanese');
console.log('chips:', await page.$$eval('.chip', (els) => els.map((e) => e.textContent.trim())));

await page.goto(`${url}#q=French`);
await page.reload();
await page.waitForSelector('.panel');
await page.waitForTimeout(2500);
await shot('3-french-details');

await page.goto(url);
await page.reload();
await page.waitForSelector('.toolbar');
const t1 = Date.now();
await page.click('text=Expand all');
await settle();
console.log(`expand all + settle ${Date.now() - t1}ms`);
console.log('count:', await page.$eval('.count', (e) => e.textContent));
await shot('4-expand-all');
console.log('all-nodes pan frame ms', await panFps());

await page.click('.toolbar button:text-is("Wheel")');
await settle();
await page.click('.toolbar button:text-is("Fit")');
await settle();
await shot('5-expand-all-wheel');

// deep zoom into the Romance languages with everything expanded: labels must appear
await page.click('.toolbar button:text-is("Grove")');
await settle();
await page.click('.toolbar button:text-is("Fit")');
await settle();
await shot('5b-expand-all-grove-fit');
await page.evaluate(() => {
  const r = window.__languageTree;
  const i = r.tree.byId.get('roma1334');
  const tips = [];
  for (let j = i; j < r.tree.end[i]; j++) if (r.layout.isTip[j]) tips.push(j);
  r.fitNodes(tips, false, false, true);
});
await settle();
await shot('6-zoomed-romance');
console.log('zoomed pan frame ms', await panFps());

// "+1 level" and hover tooltip
await page.goto(url);
await page.reload();
await page.waitForSelector('.toolbar');
await settle();
await page.click('.toolbar button:text-is("+1 level")');
await settle();
const screenPos = (id) =>
  page.evaluate((id) => {
    const r = window.__languageTree;
    const i = r.tree.byId.get(id);
    const L = r.layout, t = r.transform;
    const rect = document.querySelector('canvas').getBoundingClientRect();
    return { x: rect.left + t.x + t.k * L.x[i], y: rect.top + t.y + t.k * L.y[i] };
  }, id);
const NODE = 'clas1257'; // Classical Indo-European, visible after +1 level
const pos = await screenPos(NODE);
await page.mouse.move(pos.x - 20, pos.y + 20);
await page.mouse.move(pos.x, pos.y, { steps: 4 });
await page.waitForTimeout(200);
console.log('tooltip:', await page.$eval('.tip', (e) => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => 'NONE'));
await shot('7-plus-one-level-hover');

// click to expand Germanic: count grows, the node stays where it was clicked, details open
const before = await page.$eval('.count', (e) => e.textContent);
await page.mouse.click(pos.x, pos.y);
await settle();
const after = await screenPos(NODE);
console.log(
  `click-expand: ${before} -> ${await page.$eval('.count', (e) => e.textContent)}; ` +
    `node moved ${Math.hypot(after.x - pos.x, after.y - pos.y).toFixed(0)}px to x=${after.x.toFixed(0)} ` +
    `(${after.x < 1440 - 400 ? 'clear of' : 'UNDER'} the details panel); panel: ${await page.$eval('.panel h2', (e) => e.textContent).catch(() => 'NONE')}`,
);
await shot('8-click-expand-germanic');

// map view: one dot per language
await page.goto(`${url}#mode=map`);
await page.reload();
await page.waitForSelector('.toolbar');
await settle();
await shot('9-map');
console.log('map:', await page.$eval('.count', (e) => e.textContent));
console.log('map pan frame ms', await panFps());
await page.goto(`${url}#q=Japanese,Bantu&mode=map`);
await page.reload();
await page.waitForSelector('.chip');
await settle();
await shot('10-map-search');
await page.goto(`${url}#mode=map`);
await page.reload();
await page.waitForSelector('.toolbar');
await page.click('.toolbar button:text-is("Vitality")');
await settle();
await shot('11-map-vitality');
console.log('hash after colour switch:', await page.evaluate(() => location.hash));

// grove: thickness by languages (the toggle) vs speakers (the default, screenshot 4)
await page.goto(`${url}`);
await page.reload();
await page.waitForSelector('.toolbar');
await settle();
await page.click('.toolbar button:text-is("Expand all")');
await settle();
await page.click('.toolbar button:has-text("Thickness")');
await settle();
await shot('11b-expand-all-by-languages');
console.log('thickness button now:', await page.$eval('.toolbar button:has-text("Thickness")', (e) => e.textContent));

// wheel: Shift + drag spins it (and does not pan); the spin buttons flick it
await page.goto(`${url}#mode=wheel`);
await page.reload();
await page.waitForSelector('.toolbar');
await settle();
const wheelState = () => page.evaluate(() => ({ rot: window.__languageTree.rotation, x: window.__languageTree.transform.x }));
const w0 = await wheelState();
await page.keyboard.down('Shift');
await page.mouse.move(1000, 450);
await page.mouse.down();
for (let k = 1; k <= 20; k++) await page.mouse.move(1000 - k * 4, 450 + k * 12);
await page.mouse.up();
await page.keyboard.up('Shift');
await page.waitForTimeout(100);
const w1 = await wheelState();
await page.click('.toolbar button[aria-label="Spin clockwise"]');
await page.waitForTimeout(400);
const w2 = await wheelState();
await page.waitForTimeout(3000);
const w3 = await wheelState();
console.log(
  `spin: drag turned ${(w1.rot - w0.rot).toFixed(2)} rad (camera moved ${Math.abs(w1.x - w0.x).toFixed(0)}px); ` +
    `flick turned ${(w2.rot - w1.rot).toFixed(2)} rad, then ${(w3.rot - w2.rot).toFixed(2)} more before stopping`,
);
await shot('12-wheel-spun');

console.log(errors.length ? `CONSOLE ERRORS:\n${errors.join('\n')}` : 'no console errors');
await browser.close();
