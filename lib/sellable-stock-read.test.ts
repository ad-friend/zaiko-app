import { strict as assert } from "node:assert";
import { test } from "node:test";
// @ts-expect-error Node type stripping
import { fetchKanriFba } from "./sellable-stock-read.ts";

const env = { KANRI_FBA_URL: "https://example.invalid", KANRI_ACCESS_CLIENT_ID: "id", KANRI_ACCESS_CLIENT_SECRET: "secret", KANRI_READONLY_KEY: "key" };

test("02 の応答を取得する", async () => {
  const result = await fetchKanriFba({ env, fetch: async (_url, init) => {
    assert.equal(init?.cache, "no-store");
    assert.deepEqual(init?.headers, { "CF-Access-Client-Id": "id", "CF-Access-Client-Secret": "secret", Authorization: "Bearer key" });
    return new Response('{"status":"ok"}', { status: 200 });
  } });
  assert.deepEqual(result, { ok: true, data: { status: "ok" } });
});

test("設定不足、401、JSON 不正は理由付きで失敗する", async () => {
  assert.equal((await fetchKanriFba({ env: {} })).ok, false);
  assert.equal((await fetchKanriFba({ env, fetch: async () => new Response("", { status: 401 }) })).ok, false);
  assert.equal((await fetchKanriFba({ env, fetch: async () => new Response("invalid") })).ok, false);
});

