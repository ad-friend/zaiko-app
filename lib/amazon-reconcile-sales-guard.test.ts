// @ts-nocheck
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../app/api/amazon/reconcile-sales/route';

function fake({ duplicate = true, roots = 2, lineError = false } = {}) {
  const db = {
    amazon_orders: Array.from({ length: duplicate ? 2 : 1 }, () => ({ amazon_order_id: 'A', sku: 'S', quantity: 1, reconciliation_status: 'pending' })),
    inbound_items: Array.from({ length: roots }, (_, i) => ({ id: i + 1, order_id: 'A', parent_item_id: null, jan_code: 'J', effective_unit_price: 10, settled_at: null, created_at: '2020-01-01' })),
    sku_mappings: [{ sku: 'S', jan_code: 'J', quantity: 1, platform: 'Amazon' }],
    sales_transactions: [{ id: 1, amazon_order_id: 'A', sku: 'S', amount: 100, transaction_type: 'Order', amount_type: 'Principal', amount_description: '', posted_date: '2020-01-01', stock_id: null, status: null }],
  };
  global.__fakeDb = { from(table) {
    let filters = [], patch = null, head = false, start = 0, end = Infinity;
    const q = { select(_c, opts) { head = !!opts?.head; return q }, update(p) { patch = p; return q },
      eq(k,v) { filters.push(r => r[k] === v); return q }, is(k,v) { filters.push(r => r[k] == null && v == null || r[k] === v); return q },
      not(k,_op,v) { filters.push(r => v === null ? r[k] != null : r[k] !== v); return q }, in(k,v) { filters.push(r => v.includes(r[k])); return q },
      gt(k,v) { filters.push(r => r[k] > v); return q }, or() { return q }, order() { return q }, range(a,b) { start=a; end=b; return q },
      then(resolve) { if (table === 'amazon_orders' && lineError) return resolve({ data: null, error: { message: 'read error' } });
        const rows = db[table].filter(r => filters.every(f => f(r))).slice(start,end+1); if (patch) rows.forEach(r => Object.assign(r,patch));
        resolve({ data: head ? null : rows.map(r => ({...r})), count: head ? rows.length : null, error: null }); } };
    return q;
  } };
  return db;
}
async function run() { const r = await POST({ json: async () => ({}) } as never); assert.equal(r.status, 200); return r.json(); }
test('duplicate shortage holds every update', async () => { const db=fake({roots:1}); const before=structuredClone(db); const result=await run(); assert.deepEqual(db,before); assert.deepEqual(result.duplicateHeldOrderIds,['A']); });
test('duplicate with enough roots reconciles', async () => { const db=fake(); const result=await run(); assert.equal(result.reconciledCount,1); assert.ok(db.inbound_items.every(r=>r.settled_at)); });
test('single line retains normal reconciliation', async () => { const db=fake({duplicate:false,roots:1}); const result=await run(); assert.equal(result.reconciledCount,1); assert.ok(db.inbound_items[0].settled_at); });
test('unreadable order lines hold every update', async () => { const db=fake({lineError:true}); const before=structuredClone(db); const result=await run(); assert.deepEqual(db,before); assert.deepEqual(result.duplicateHeldOrderIds,['A']); });
