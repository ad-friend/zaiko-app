import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-ignore Node runs this test directly with its TypeScript extension.
import { buildOrdersDateQuery } from '../../lib/amazon-orders-query.ts';

// Copy of the original date calculations, with the clock fixed for comparison.
function original(startDate: string | null, endDate: string | null, minutesRaw: string | null, now: Date) {
  let createdAfter: string;
  if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate.trim())) createdAfter = `${startDate.trim()}T00:00:00Z`;
  else {
    const d = new Date(now); d.setDate(d.getDate() - 14);
    createdAfter = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T00:00:00Z`;
  }
  const safeNow = new Date(now); safeNow.setMinutes(safeNow.getMinutes() - 5);
  const safeBefore = safeNow.toISOString().slice(0, 19) + 'Z';
  let end: string | null = null;
  if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate.trim())) {
    const d = new Date(endDate.trim() + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); end = d.toISOString().slice(0, 19) + 'Z';
  }
  const createdBefore = end && new Date(end) < new Date(safeBefore) ? end : safeBefore;
  const n = minutesRaw == null ? NaN : Number(String(minutesRaw).trim());
  const m = Number.isFinite(n) && Math.floor(n) >= 1 ? Math.min(Math.floor(n), 60 * 24) : null;
  if (m != null && !startDate) { const d = new Date(now); d.setMinutes(d.getMinutes() - m); createdAfter = d.toISOString().slice(0, 19) + 'Z'; }
  if (new Date(createdAfter) >= new Date(createdBefore)) { const b = new Date(createdBefore); b.setMinutes(b.getMinutes() - 1); createdAfter = b.toISOString().slice(0, 19) + 'Z'; }
  return { CreatedAfter: createdAfter, CreatedBefore: createdBefore };
}
const now = new Date('2026-12-04T10:30:45.123Z');
test('updatedHours 26', () => assert.deepEqual(buildOrdersDateQuery(null, null, null, '26', now), { LastUpdatedAfter: '2026-12-03T08:30:45Z', LastUpdatedBefore: '2026-12-04T10:25:45Z' }));
for (const hours of ['1', '72']) test(`updatedHours ${hours}`, () => {
  const result = buildOrdersDateQuery(null, null, null, hours, now);
  assert.equal(result.LastUpdatedAfter, new Date(now.getTime() - Number(hours) * 3600000).toISOString().slice(0, 19) + 'Z');
  assert.equal(result.LastUpdatedBefore, '2026-12-04T10:25:45Z');
  assert.equal('CreatedAfter' in result || 'CreatedBefore' in result, false);
});
for (const hours of [null, '0', '73', 'abc', '1.5', '']) test(`invalid updatedHours ${hours}`, () => assert.deepEqual(buildOrdersDateQuery(null, null, null, hours, now), original(null, null, null, now)));
for (const time of ['2026-03-01T00:02:00Z', '2026-01-01T00:00:00Z', '2028-03-01T23:59:00Z']) {
  for (const [start, end, minutes] of [[null, null, null], ['2025-12-31', '2026-01-01', null], ['2030-01-01', '2030-12-31', null], [null, null, '1'], [null, null, '3000'], ['', '2030-01-01', '12'], ['invalid', null, '10']]) {
    test(`original equivalence ${time} ${start} ${end} ${minutes}`, () => { const clock = new Date(time); assert.deepEqual(buildOrdersDateQuery(start, end, minutes, null, clock), original(start, end, minutes, clock)); });
  }
}
test('cron recent query', () => { const source = readFileSync(new URL('../../app/api/cron/run/route.ts', import.meta.url), 'utf8'); const part = source.slice(source.indexOf('async function runOrdersRecentPoll'), source.indexOf('async function runAutoReconcile')); assert.match(part, /fetch-orders\?updatedHours=26/); assert.doesNotMatch(part, /startDate=/); });
test('cancellation and item retries remain', () => { const source = readFileSync(new URL('../../app/api/amazon/fetch-orders/route.ts', import.meta.url), 'utf8'); assert.match(source, /order\.OrderStatus === "Canceled"[\s\S]*?handleOrderCancellation\(amazonOrderId\)/); assert.match(source, /attempt = 1; attempt <= 3; attempt\+\+[\s\S]*?operation: "getOrderItems"/); });
