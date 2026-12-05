import assert from "node:assert/strict";
import { isReadonlyApiRequest } from "./readonly-api-auth";

async function main() {
  process.env.READONLY_API_KEY = "test-readonly";
  const path = "/api/readonly/sellable-stock";
  for (const [method, auth, expected] of [
    ["GET", "Bearer test-readonly", true],
    ["GET", null, false],
    ["GET", "Bearer wrong", false],
    ["POST", "Bearer test-readonly", false],
  ] as const) assert.equal(await isReadonlyApiRequest(path, method, auth), expected);
}
main().catch(e => { console.error(e); process.exit(1); });
