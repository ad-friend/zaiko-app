import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { createRequire } from 'node:module';
import { computeSalesTransactionIdempotencyKey as key } from '../../lib/sales-transaction-idempotency';
import { applyCanonicalToSalesTransactionRowForApi as canonical } from '../../lib/canonical-sales-transaction';
import { computeSuggestedRefundQty } from '../../lib/refund-qty-from-details';
import type { SalesTransactionRow } from '../../lib/amazon-financial-events';

const require = createRequire(import.meta.url);
const db = new Map<string, Record<string, unknown>>();
const fake = { from() { return {
  upsert(rows: Record<string, unknown>[]) { for (const row of rows) db.set(String(row.idempotency_key), { ...db.get(String(row.idempotency_key)), ...row }); return { select: async () => ({ data: rows, error: null }) }; },
  select() { return { in: async (_: string, keys: string[]) => ({ data: keys.filter(k => db.has(k)).map(idempotency_key => ({ idempotency_key })), error: null }) }; },
}; } };
function load(file: string) {
  const source = fs.readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const exports: Record<string, unknown> = {};
  const resolve = (name: string) => name === '@/lib/supabase' ? { supabase: fake } : name.startsWith('@/lib/') ? require('../../lib/' + name.slice(6)) : require(name);
  vm.runInNewContext(js, { exports, require: resolve, process: { env: {} }, console, setTimeout });
  return exports as unknown as typeof import('../../lib/amazon-financial-events');
}
const current = load('lib/amazon-financial-events.ts');
const old = load('tests/same-amount-rows/fixtures/元の_amazon-financial-events.ts.txt');
const files = fs.readdirSync('tests/same-amount-rows/fixtures').filter(f => f.endsWith('.json'));
const keys = (rows: SalesTransactionRow[]) => Array.from(rows, r => key({ ...canonical(r), dedupe_slot: r.dedupe_slot ?? 0 })).sort();
for (const file of files) test(`fixture ${file}`, () => {
  const events = current.extractFinancialEventsPayload(JSON.parse(fs.readFileSync(`tests/same-amount-rows/fixtures/${file}`, 'utf8')));
  const rows = current.financialEventsPayloadToRows(events);
  const before = old.financialEventsPayloadToRows(events);
  const agg = (rs: SalesTransactionRow[]) => { const m: Record<string, [number, number]> = {}; for (const r of rs) { const k = JSON.stringify([r.amazon_order_id,r.transaction_type,r.amount_type,r.amount_description]); const x = m[k] ?? [0,0]; x[0]++; x[1] += r.amount; m[k] = x; } return m; };
  // Amazon ????????????????????????????
  const expected: Record<string, [number, number]> = {};
  for (const [type, list] of [['Order', events.ShipmentEventList ?? []], ['Refund', events.RefundEventList ?? []]] as const) {
    for (const ev of list) for (const item of [...(ev.ShipmentItemList ?? []), ...(ev.ShipmentItemAdjustmentList ?? [])]) {
      for (const [amountType, components] of [['Charge', item.ItemChargeList ?? []], ['Fee', item.ItemFeeList ?? []], ['ChargeAdjustment', item.ItemChargeAdjustmentList ?? []], ['FeeAdjustment', item.ItemFeeAdjustmentList ?? []]] as const) {
        for (const component of components) {
          const c = component as { ChargeAmount?: { CurrencyAmount?: number }; FeeAmount?: { CurrencyAmount?: number }; ChargeType?: string; FeeType?: string };
          const charge = amountType === 'Charge' || amountType === 'ChargeAdjustment';
          const raw = charge ? c.ChargeAmount?.CurrencyAmount : c.FeeAmount?.CurrencyAmount;
          if (raw == null) continue;
          const description = charge ? c.ChargeType : c.FeeType;
          let amount = Number(raw);
          if ((amountType === 'Fee' || amountType === 'FeeAdjustment') && !(type === 'Refund' && description === 'Commission') && amount > 0) amount = -amount;
          if (amountType === 'ChargeAdjustment' && type !== 'Refund' && amount > 0) amount = -amount;
          const k = JSON.stringify([ev.AmazonOrderId?.trim() ?? null, type, amountType, description?.trim() ?? null]);
          const x = expected[k] ?? [0, 0]; x[0]++; x[1] += amount; expected[k] = x;
        }
      }
      // M-03 v223：割引（PromotionList・PromotionAdjustmentList）は Amazon の符号のまま1件1行
      const promos = [...((item as { PromotionList?: unknown[] }).PromotionList ?? []), ...((item as { PromotionAdjustmentList?: unknown[] }).PromotionAdjustmentList ?? [])] as Array<{ PromotionType?: string; PromotionAmount?: { CurrencyAmount?: number } }>;
      for (const p of promos) {
        const raw = p.PromotionAmount?.CurrencyAmount;
        if (raw == null) continue;
        const k = JSON.stringify([ev.AmazonOrderId?.trim() ?? null, type, 'Promotion', p.PromotionType?.trim() ?? null]);
        const x = expected[k] ?? [0, 0]; x[0]++; x[1] += Number(raw); expected[k] = x;
      }
    }
  }
  assert.deepEqual(agg(rows), expected);
  const notPromo = rows.filter(r => r.amount_type !== 'Promotion');
  assert.deepEqual(agg(notPromo), agg(before));
  assert.equal(new Set(keys(rows)).size, rows.length);
  assert.deepEqual(keys(rows), keys(current.financialEventsPayloadToRows(events)));
  assert.deepEqual(keys(notPromo.filter(r => !r.dedupe_slot)), [...new Set(keys(before))].sort());
  if (file.includes('503-441')) assert.deepEqual(keys(notPromo), keys(before));
  const split = [...(events.ShipmentEventList ?? []).map(e => ({ ShipmentEventList: [e] })), ...(events.RefundEventList ?? []).map(e => ({ RefundEventList: [e] }))];
  assert.deepEqual(keys(rows), keys(split.reverse().flatMap(e => current.financialEventsPayloadToRows(e))));
  if (file.includes('250-009')) assert.equal(computeSuggestedRefundQty(rows.filter(r => r.transaction_type === 'Refund')), 5);
});
test('canonical の同値と異値を保存キーで区別', () => {
 const item = (desc: string, amount: number) => ({ SellerSKU: 's', ItemChargeList: [{ ChargeType: desc, ChargeAmount: { CurrencyAmount: amount } }] });
 const rows = current.financialEventsPayloadToRows({ ShipmentEventList: [{ AmazonOrderId: 'a', PostedDate: '2026-01-01T00:00:00Z', ShipmentItemList: [item('Principal', 1), item('Ｐｒｉｎｃｉｐａｌ', 1), item('Tax', 1)] }] });
 assert.deepEqual(Array.from(rows, r => r.dedupe_slot), [0,1,0]); assert.equal(new Set(keys(rows)).size, 3);
});
test('補填の印を維持', () => {
 const events = { AdjustmentEventList: [{ PostedDate: '2026-01-01T00:00:00Z', AdjustmentType: 'X', AdjustmentItemList: [{ SellerSKU: 's', Quantity: 2, TotalAmount: { CurrencyAmount: 20 }, PerUnitAmount: { CurrencyAmount: 10 } }] }] };
 assert.deepEqual(keys(current.financialEventsPayloadToRows(events)), keys(old.financialEventsPayloadToRows(events)));
});
test('既存の slot 0 に upsert し処理印を維持', async () => {
 const events = current.extractFinancialEventsPayload(JSON.parse(fs.readFileSync(`tests/same-amount-rows/fixtures/${files.find(f => f.includes('250-009'))}`, 'utf8')));
 const rows = current.financialEventsPayloadToRows(events); const k = keys([rows[0]])[0]; db.clear(); db.set(k, { status: 'reconciled', stock_id: 123 });
 await current.upsertSalesTransactionRows(rows); assert.equal(db.get(k)?.status, 'reconciled'); assert.equal(db.get(k)?.stock_id, 123);
 for (const [id, row] of db) if (id !== k) { assert.ok(!('status' in row)); assert.ok(!('stock_id' in row)); }
});
