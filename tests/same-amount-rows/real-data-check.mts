// 実データでの確かめ（読むだけ）：Amazon の生の売上の出来事を、元の作りと新しい作りに通して比べる。
// 使い方：node --import tsx tests/same-amount-rows/real-data-check.mts <生データのフォルダ> <結果の JSON>
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { createRequire } from 'node:module';
import { computeSalesTransactionIdempotencyKey as key } from '../../lib/sales-transaction-idempotency';
import { applyCanonicalToSalesTransactionRowForApi as canonical } from '../../lib/canonical-sales-transaction';

const require = createRequire(import.meta.url);
function load(file: string) {
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const exports: Record<string, unknown> = {};
  const resolve = (name: string) => name === '@/lib/supabase' ? { supabase: {} } : name.startsWith('@/lib/') ? require('../../lib/' + name.slice(6)) : require(name);
  vm.runInNewContext(js, { exports, require: resolve, process: { env: {} }, console, setTimeout });
  return exports as any;
}
const cur = load('lib/amazon-financial-events.ts');
const old = load('tests/same-amount-rows/fixtures/元の_amazon-financial-events.ts.txt');
const k = (r: any) => key({ ...canonical(r), dedupe_slot: r.dedupe_slot ?? 0 });

const [dir, outFile] = process.argv.slice(2);
const res: any = { orders: 0, rowsAmazon: 0, rowsNew: 0, rowsOldDistinct: 0, problems: [] as any[], notIngested: {} as Record<string, { lines: number; amount: number }>, eventLists: {} as Record<string, number>, descs: {} as Record<string, number>, crossEventSameKey: [] as any[] };
const add = (m: Record<string, { lines: number; amount: number }>, kk: string, a: number) => { const x = m[kk] ?? { lines: 0, amount: 0 }; x.lines++; x.amount += a; m[kk] = x; };

for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
  const id = path.basename(f, '.json');
  const pages: any[] = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const ev: any = {};
  for (const p of pages) for (const [name, list] of Object.entries(p)) { if (!Array.isArray(list)) continue; ev[name] = [...(ev[name] ?? []), ...list]; res.eventLists[name] = (res.eventLists[name] ?? 0) + list.length; }
  res.orders++;
  // Amazon 側の数：出荷・返金の品目の Charge/Fee/ChargeAdjustment/FeeAdjustment の行（新しい作りが入れるはずの行）
  const expected: Record<string, { lines: number; amount: number }> = {};
  for (const [type, list] of [['Order', ev.ShipmentEventList ?? []], ['Refund', ev.RefundEventList ?? []]] as const) {
    for (const e of list) for (const it of [...(e.ShipmentItemList ?? []), ...(e.ShipmentItemAdjustmentList ?? [])]) {
      for (const [lk, at] of [['ItemChargeList', 'Charge'], ['ItemFeeList', 'Fee'], ['ItemChargeAdjustmentList', 'ChargeAdjustment'], ['ItemFeeAdjustmentList', 'FeeAdjustment']]) {
        for (const c of it[lk] ?? []) {
          const raw = (c.ChargeAmount ?? c.FeeAmount)?.CurrencyAmount; if (raw == null) continue;
          const d = (c.ChargeType ?? c.FeeType ?? '').trim();
          add(expected, JSON.stringify([type, d]), Math.abs(Number(raw)));
          res.descs[`${type}/${at}/${d}`] = (res.descs[`${type}/${at}/${d}`] ?? 0) + 1;
          res.rowsAmazon++;
        }
      }
      // 今の作りがもともと入れていない行（参考）
      for (const lk of ['PromotionList', 'PromotionAdjustmentList', 'ItemTaxWithheldList']) {
        for (const c of it[lk] ?? []) {
          const comps = lk === 'ItemTaxWithheldList' ? (c.TaxesWithheld ?? []) : [c];
          for (const x of comps) { const a = Number((x.PromotionAmount ?? x.ChargeAmount)?.CurrencyAmount ?? 0); if (a) add(res.notIngested, `${type}/${lk}/${x.PromotionType ?? x.ChargeType ?? ''}`, a); }
        }
      }
    }
  }
  const all = cur.financialEventsPayloadToRows(ev);
  const rowsNew = all.filter((r: any) => r.transaction_type === 'Order' || r.transaction_type === 'Refund');
  const oldAll = old.financialEventsPayloadToRows(ev);
  res.rowsNew += rowsNew.length;
  const got: Record<string, { lines: number; amount: number }> = {};
  for (const r of rowsNew) add(got, JSON.stringify([r.transaction_type, (r.amount_description ?? '').trim()]), Math.abs(Number(r.amount)));
  const newKeys = all.map(k); const oldKeys = [...new Set(oldAll.map(k))];
  res.rowsOldDistinct += oldKeys.filter(x => true).length;
  const p: string[] = [];
  // ①行の数と金額が Amazon と同じ
  for (const kk of new Set([...Object.keys(expected), ...Object.keys(got)])) {
    const a = expected[kk], b = got[kk];
    if (!a || !b || a.lines !== b.lines || Math.abs(a.amount - b.amount) > 0.005) p.push(`数・金額が違う ${kk} Amazon=${JSON.stringify(a)} 新=${JSON.stringify(b)}`);
  }
  // ②印が全部ちがう（まとまらない）— 別の出来事どうしで同じ印になるものは別に数える
  const dup = newKeys.length - new Set(newKeys).size;
  if (dup) res.crossEventSameKey.push({ order: id, 重なり: dup });
  // ③元の印は全部残る（既にある行がそのまま使われる）
  const ns = new Set(newKeys); const lost = oldKeys.filter(x => !ns.has(x)).length;
  if (lost) p.push(`元の印が ${lost} 個なくなる`);
  // ④補填などそのほかの行は元と同じ
  const oth = (rs: any[]) => rs.filter(r => r.transaction_type !== 'Order' && r.transaction_type !== 'Refund').map(k).sort().join('|');
  if (oth(all) !== oth(oldAll)) p.push('補填などの印が変わった');
  // ⑤出来事の並び・ページの分かれ方を変えても印が同じ
  const split = [...(ev.ShipmentEventList ?? []).map((e: any) => ({ ShipmentEventList: [e] })), ...(ev.RefundEventList ?? []).map((e: any) => ({ RefundEventList: [e] })), ...(ev.AdjustmentEventList ?? []).map((e: any) => ({ AdjustmentEventList: [e] }))].reverse();
  if (split.flatMap((e: any) => cur.financialEventsPayloadToRows(e)).map(k).sort().join('|') !== [...newKeys].sort().join('|')) p.push('並びを変えると印が変わる');
  if (p.length) res.problems.push({ order: id, p });
}
fs.writeFileSync(outFile, JSON.stringify(res, null, 1));
console.log(JSON.stringify({ 注文: res.orders, Amazonの行: res.rowsAmazon, 新しい作りの行: res.rowsNew, 問題のある注文: res.problems.length, 別の出来事で同じ印: res.crossEventSameKey.length, 出来事の種類: res.eventLists, もともと入れていない行: res.notIngested }, null, 1));
