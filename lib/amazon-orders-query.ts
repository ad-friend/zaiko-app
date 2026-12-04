function parseDateRange(startDate: string | null, endDate: string | null, now: Date): { createdAfter: string; createdBefore: string } {
  let createdAfter: string;
  if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate.trim())) {
    createdAfter = `${startDate.trim()}T00:00:00Z`;
  } else {
    const d = new Date(now);
    d.setDate(d.getDate() - 14);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    createdAfter = `${y}-${m}-${day}T00:00:00Z`;
  }
  // SP-APIの「2分ルール」回避: Now を直接渡さず、少し過去（5分前）を指定する（常にクランプする）
  const safeNow = new Date(now);
  safeNow.setMinutes(safeNow.getMinutes() - 5);
  const safeBefore = safeNow.toISOString().slice(0, 19) + "Z";

  let createdBeforeFromEndDate: string | null = null;
  if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate.trim())) {
    const endDay = new Date(endDate.trim() + "T00:00:00Z");
    endDay.setUTCDate(endDay.getUTCDate() + 1);
    createdBeforeFromEndDate = endDay.toISOString().slice(0, 19) + "Z";
  }

  const createdBefore =
    createdBeforeFromEndDate && new Date(createdBeforeFromEndDate) < new Date(safeBefore)
      ? createdBeforeFromEndDate
      : safeBefore;
  return { createdAfter, createdBefore };
}

function parseMinutesRange(minutesRaw: string | null): number | null {
  const n = minutesRaw == null ? NaN : Number(String(minutesRaw).trim());
  if (!Number.isFinite(n)) return null;
  const m = Math.floor(n);
  if (m < 1) return null;
  // 極端に大きいと負荷が跳ねるので上限を設ける（毎分ジョブ向け）
  return Math.min(m, 60 * 24);
}

export function buildOrdersDateQuery(startDate: string | null, endDate: string | null, minutesRaw: string | null, updatedHours: string | null, now: Date): Record<string, string> {
  if (updatedHours != null && /^\d+$/.test(updatedHours.trim())) {
    const hours = Number(updatedHours.trim());
    if (hours >= 1 && hours <= 72) {
      return {
        LastUpdatedAfter: new Date(now.getTime() - hours * 60 * 60 * 1000).toISOString().slice(0, 19) + "Z",
        LastUpdatedBefore: new Date(now.getTime() - 5 * 60 * 1000).toISOString().slice(0, 19) + "Z",
      };
    }
  }
  const minutes = parseMinutesRange(minutesRaw);
  let { createdAfter, createdBefore } = parseDateRange(startDate, endDate, now);
  if (minutes != null && !startDate) {
    const d = new Date(now);
    d.setMinutes(d.getMinutes() - minutes);
    createdAfter = d.toISOString().slice(0, 19) + "Z";
  }
  if (new Date(createdAfter) >= new Date(createdBefore)) {
    const b = new Date(createdBefore);
    b.setMinutes(b.getMinutes() - 1);
    createdAfter = b.toISOString().slice(0, 19) + "Z";
  }
  return { CreatedAfter: createdAfter, CreatedBefore: createdBefore };
}
