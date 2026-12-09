/** 厳密な暦日と JST の半開区間を検証する。 */
export function parseAmazonSalesRange(from: string | null, to: string | null) {
  function date(value: string | null): number | null {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const time = Date.parse(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) return null;
    return time;
  }
  const start = date(from), end = date(to);
  if (start === null || end === null || end <= start || end - start > 366 * 86400000) return null;
  return { from: from!, to: to!, startIso: new Date(start - 9 * 3600000).toISOString(), endIso: new Date(end - 9 * 3600000).toISOString() };
}
