// @ts-ignore Node type stripping
import { buildOrdersDateQuery } from "./amazon-orders-query.ts";
export async function fetchOrdersMirror(input: any, deps: { mode: string; guardFrom: string; now: () => number; mirror: (window: {start: string; end: string}) => Promise<any>; client: () => Promise<any>; mark: (db: any, ids: string[]) => Promise<any>; reflect: (db: any, options: any) => Promise<any> }) {
  if (deps.mode !== "入れる") return { status: 409, body: { error: "まだ切り替えていません" } };
  const valid = (x: unknown) => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) && !Number.isNaN(Date.parse(x + "T00:00:00Z")) && new Date(x + "T00:00:00Z").toISOString().slice(0, 10) === x;
  if (!valid(input?.startDate) || !valid(input?.endDate) || input.startDate > input.endDate) return { status: 400, body: { error: "開始日と終了日を正しく指定してください" } };
  const started = deps.now();
  const dates = buildOrdersDateQuery(input.startDate, input.endDate, null, null, new Date(started));
  if (new Date(input.startDate + "T00:00:00Z").getTime() >= Date.parse(dates.CreatedBefore)) return { status: 400, body: { error: "取得できる期間を指定してください" } };
  const r = await deps.mirror({ start: dates.CreatedAfter, end: dates.CreatedBefore });
  const db = await deps.client();
  await deps.mark(db, r.savedOrderIds);
  if (deps.now() - started >= 150000) return { status: 200, body: { message: `注文 ${r.fetched}件・反映は次の回へ`, fetched: r.fetched, remaining: null } };
  const result = await deps.reflect(db, { mode: "入れる", guardFrom: deps.guardFrom, deadline: started + 190000 });
  const c = result.counts;
  return { status: 200, body: { fetched: r.fetched, inserted: c["入れる"] ?? 0, same: c["同じ"] ?? 0, review: c["確認が要る"] ?? 0, remaining: result.remaining, failures: result.failures, message: `注文 ${r.fetched}件・入れた ${c["入れる"] ?? 0}件・同じ ${c["同じ"] ?? 0}件・確認が要る ${c["確認が要る"] ?? 0}件・残り ${result.remaining}件・失敗 ${result.failures}件` } };
}
