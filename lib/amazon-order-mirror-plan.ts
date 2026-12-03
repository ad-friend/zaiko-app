export type Window = { start: string; end: string };
export type MirrorState = { w: string | null; window?: Window | null; token?: string | null; tokenIssuedAt?: string | null };
export type RunResult = { type: "complete" } | { type: "continue"; window: Window; token: string; tokenIssuedAt: string } | { type: "failure" | "429" };
const minute = 60_000;
const day = 24 * 60 * minute;
const iso = (ms: number) => new Date(ms).toISOString();
const time = (value: string | Date) => { const n = new Date(value).getTime(); if (!Number.isFinite(n)) throw new Error("Invalid time"); return n; };

export function planInitial(now: string | Date) {
  const started = time(now);
  return { startedAt: iso(started), start: iso(started - 90 * day), end: iso(started - 3 * minute), statuses: ["PENDING", "PENDING_AVAILABILITY", "UNSHIPPED", "PARTIALLY_SHIPPED"], completedW: iso(started - 15 * minute) };
}
export function planWindow(state: MirrorState, now: string | Date) {
  const current = time(now);
  if (!state.w) return { type: "initial" as const, ...planInitial(now) };
  const start = time(state.w) - 15 * minute;
  const window = state.window ?? { start: iso(start), end: iso(Math.min(current - 3 * minute, start + day)) };
  if (time(window.end) <= time(window.start) || time(window.end) <= time(state.w)) throw new Error("時計の異常");
  const age = state.tokenIssuedAt ? current - time(state.tokenIssuedAt) : Infinity;
  const token = state.token && age >= 0 && age < day ? state.token : null;
  return { type: "window" as const, window, token };
}
export function advanceAfterRun(state: MirrorState, result: RunResult): MirrorState {
  if (result.type === "failure" || result.type === "429") return { ...state };
  if (result.type === "continue") return { ...state, window: { ...result.window }, token: result.token, tokenIssuedAt: result.tokenIssuedAt };
  if (!state.window) throw new Error("No fixed window to complete");
  return { ...state, w: state.window.end, window: null, token: null, tokenIssuedAt: null };
}
export function planDaily(dailyState: { completedDate?: string | null }, now: string | Date) {
  const current = time(now);
  const japan = new Date(current + 9 * 60 * minute);
  const date = japan.toISOString().slice(0, 10);
  if (japan.getUTCHours() * 60 + japan.getUTCMinutes() < 390 || dailyState.completedDate === date) return null;
  const end = current - 3 * minute;
  return { date, start: iso(end - 2 * day), end: iso(end) };
}
