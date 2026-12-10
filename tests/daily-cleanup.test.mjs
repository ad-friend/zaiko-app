import test from "node:test";
import assert from "node:assert/strict";
import { runDailyCleanup } from "../lib/daily-cleanup.ts";

test("Tokyo day controls cleanup and failure does not stop cron", async () => {
  let state = null;
  let jobs = 0, notices = 0;
  const deps = { getState: async () => state, setState: async (_, value) => { state = value; }, cleanJobs: async () => { jobs++; }, cleanNotices: async () => { notices++; } };
  await runDailyCleanup(deps, new Date("2026-12-10T00:00:00Z"));
  await runDailyCleanup(deps, new Date("2026-12-10T01:00:00Z"));
  assert.equal(jobs, 1); assert.equal(notices, 1);
  await runDailyCleanup(deps, new Date("2026-12-10T15:00:00Z"));
  assert.equal(jobs, 2); assert.equal(notices, 2);
  await assert.doesNotReject(runDailyCleanup({ ...deps, getState: async () => { throw Error("state"); } }));
  await assert.doesNotReject(runDailyCleanup({ ...deps, getState: async () => null, cleanJobs: async () => { throw Error("delete"); } }));
});


