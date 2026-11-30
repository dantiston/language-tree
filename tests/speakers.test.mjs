import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSpeakers, infoboxField } from '../scripts/speakers.mjs';

const n = (raw) => parseSpeakers(raw)?.n;

test('plain and grouped numbers', () => {
  assert.equal(n('30,000'), 30000);
  assert.equal(n('2,944,356'), 2944356);
  assert.equal(n('est. 3,000,000<ref>{{cite web|url=x}}</ref>'), 3000000);
  assert.equal(n('9'), 9);
});

test('units with decimal points', () => {
  assert.equal(n('{{sigfig|7.645|2}} million<!--7.368 M all varieties-->'), 7645000);
  assert.equal(n('{{sigfig|1.677,100|2}} million'), 1677100);
  assert.equal(n('10.6 million'), 10600000);
  assert.equal(n('{{sigfig|3.23|2}} million'), 3230000);
  assert.equal(n('20 million (<small>2018-2022 estimates</small>)'), 20000000);
});

test('templated four-digit counts are not years', () => {
  assert.equal(n('{{sigfig|1860|2}}'), 1860);
  assert.equal(n('2000'), 2000);
});

test('years in parentheses are skipped and captured', () => {
  const r = parseSpeakers('(2011 census) 5,000');
  assert.equal(r.n, 5000);
  assert.equal(parseSpeakers('12,000 (2010)').year, 2010);
});

test('unknown / extinct', () => {
  assert.equal(parseSpeakers('?'), null);
  assert.equal(parseSpeakers('unknown'), null);
  assert.equal(parseSpeakers('None').extinct, true);
});

test('infobox field extraction', () => {
  const box = '{{Infobox language\n| name = X\n| speakers = {{sigfig|2395|2}}\n| date = 2010\n}}';
  assert.equal(infoboxField(box, 'speakers'), '{{sigfig|2395|2}}');
});
