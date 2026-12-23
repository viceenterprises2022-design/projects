import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fmtTime, utcClock, utcDay, utcStamp } from '../src/lib/format';
import { settlementLabel } from '../src/lib/withdraw/engine';

test('formatters give UTC whatever zone the viewer is in', () => {
  const prev = process.env.TZ;
  const t = Date.parse('2026-12-23T17:20:00Z'); // round #5993487
  for (const tz of ['Asia/Kolkata', 'America/New_York', 'UTC']) {
    process.env.TZ = tz;
    assert.equal(utcStamp(t), '2026-12-23 17:20:00');
    assert.equal(utcClock(t), '17:20:00');
    assert.equal(utcDay(t), '2026-12-23');
    assert.equal(fmtTime(t), '2026-12-23 17:20 UTC');
  }
  if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev;
  assert.equal(utcStamp(NaN), '—');
});

test('settlement label names the real upcoming cutoff', () => {
  assert.equal(settlementLabel(Date.parse('2026-12-24T18:29:00Z')), 'Thursday 18:30 UTC');
  assert.equal(settlementLabel(Date.parse('2026-12-24T18:30:00Z')), 'Friday 00:00 UTC');
});

test('no screen formats a time in the viewer or IST zone', () => {
  const files = readdirSync('src', { recursive: true }).map(String).filter(f => /\.tsx?$/.test(f));
  for (const f of files) {
    const s = readFileSync(join('src', f), 'utf8');
    assert.ok(!/Asia\/Kolkata/.test(s), `${f}: IST zone`);
    for (const m of s.matchAll(/\.toLocale(?:Date|Time)String\(([^)]*)\)|new Date\([^)]*\)\.toLocaleString\(([^)]*)\)/g))
      assert.match(m[0], /timeZone: 'UTC'/, `${f}: ${m[0]}`);
  }
});
