import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const moduleExports: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
const code = ts.transpileModule(fs.readFileSync("lib/inbound-row-shipping.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
vm.runInNewContext(code, { exports: moduleExports });
const move = moduleExports.moveRowToShipping as (rows: { id: string; basePrice: number; quantity: number }[], id: string, total: string, shipping: string) => { ok: boolean; rows: { id: string; basePrice: number; quantity: number }[]; totalPurchase: string; shipping: string; amount: number; reason?: string };
const row = (id: string, basePrice: number, quantity = 1) => ({ id, basePrice, quantity });

test("move a five yen row and reconcile the total", () => {
  const rows = [81980, 81980, 4064, 23980, 5].map((price, i) => row(String(i), price));
  const result = move(rows, "4", "192009", "");
  assert.equal(result.ok, true); assert.equal(result.rows.length, 4);
  assert.equal(result.totalPurchase, "192004"); assert.equal(result.shipping, "5");
  assert.equal(result.rows.reduce((sum, r) => sum + r.basePrice * r.quantity, 0), Number(result.totalPurchase));
});
test("preserve an empty purchase total and add to existing shipping", () => {
  const result = move([row("a", 5)], "a", "", "500");
  assert.equal(result.ok, true); assert.equal(result.totalPurchase, ""); assert.equal(result.shipping, "505");
});
test("multiply quantity by unit price", () => {
  const result = move([row("a", 30, 2)], "a", "100", "");
  assert.equal(result.ok, true); assert.equal(result.amount, 60); assert.equal(result.totalPurchase, "40"); assert.equal(result.shipping, "60");
});
test("reject a row exceeding the total, zero price, and a missing id", () => {
  assert.equal(move([row("a", 5)], "a", "4", "").ok, false);
  assert.equal(move([row("a", 0)], "a", "4", "").ok, false);
  assert.equal(move([row("a", 5)], "missing", "10", "").ok, false);
});

