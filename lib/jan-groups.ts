/** JAN は数値に変換しない。読み取りエラーでは元の JAN に戻す。 */
export async function getJanGroup(db: any, jan: string): Promise<{ jans: string[]; failed: boolean }> {
  const fallback = { jans: [jan], failed: false };
  try {
    const membership = await db.from('jan_group_jans').select('group_id').eq('jan', jan).is('removed_at', null).maybeSingle();
    if (membership.error) throw membership.error;
    if (!membership.data) return fallback;
    const group = await db.from('jan_groups').select('active').eq('id', membership.data.group_id).maybeSingle();
    if (group.error) throw group.error;
    if (!group.data?.active) return fallback;
    const members = await db.from('jan_group_jans').select('jan').eq('group_id', membership.data.group_id).is('removed_at', null);
    if (members.error) throw members.error;
    const jans = (members.data ?? []).map((row: { jan: unknown }) => row.jan);
    if (jans.some((value: unknown) => typeof value !== 'string' || !/^\d{13}$/.test(value)) || !jans.includes(jan) || new Set(jans).size !== jans.length) throw new Error('invalid JAN group');
    return jans.length >= 2 ? { jans, failed: false } : fallback;
  } catch {
    return { jans: [jan], failed: true };
  }
}

// Read the complete active membership once for a comparison run.
export async function getJanGroupMap(db: any): Promise<Map<string, string>> {
  try {
    const rows: any[] = [];
    for (let offset = 0;; offset += 1000) {
      const result = await db.from('jan_group_jans').select('jan,group_id,jan_groups!inner(active)').is('removed_at', null).eq('jan_groups.active', true).order('id').range(offset, offset + 999);
      if (result.error) throw result.error;
      rows.push(...(result.data ?? []));
      if ((result.data ?? []).length < 1000) break;
    }
    const groups = new Map<string, string[]>();
    const seen = new Set<string>();
    for (const row of rows) {
      if (typeof row.jan !== 'string' || !/^\d{13}$/.test(row.jan) || typeof row.group_id !== 'string' || seen.has(row.jan)) throw new Error('invalid JAN group');
      seen.add(row.jan);
      const members = groups.get(row.group_id) ?? [];
      members.push(row.jan); groups.set(row.group_id, members);
    }
    const result = new Map<string, string>();
    for (const [id, members] of groups) if (members.length >= 2) for (const jan of members) result.set(jan, id);
    return result;
  } catch { return new Map(); }
}
