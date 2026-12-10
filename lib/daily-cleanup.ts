type Dependencies = {
  getState: (key: string) => Promise<Record<string, unknown> | null>;
  setState: (key: string, value: Record<string, unknown>) => Promise<void>;
  cleanJobs: () => Promise<void>;
  cleanNotices: () => Promise<void>;
};

export async function runDailyCleanup(deps: Dependencies, now = new Date()): Promise<void> {
  const key = "maintenance:daily-cleanup";
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  try {
    const state = await deps.getState(key);
    if (state?.day === day) return;
    const results = await Promise.allSettled([deps.cleanJobs(), deps.cleanNotices()]);
    for (const result of results) if (result.status === "rejected") console.error("[cron/run] cleanup failed:", result.reason);
    if (results.every((result) => result.status === "fulfilled")) await deps.setState(key, { day });
  } catch (error) {
    console.error("[cron/run] daily cleanup state failed:", error);
  }
}
