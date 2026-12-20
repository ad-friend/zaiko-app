import { strict as assert } from 'node:assert';
import { test } from 'node:test';
// @ts-ignore Node type stripping
import { getJanGroup } from '../lib/jan-groups.ts';

function dbFor(rows: Record<string, unknown>[], fail = false) {
  let call = 0;
  return { from() {
    const result = rows[call++];
    const query: any = { select: () => query, eq: () => query, is: () => query,
      maybeSingle: async () => fail ? { error: new Error('offline') } : result,
      then: (resolve: (x: unknown) => unknown) => Promise.resolve(fail ? { error: new Error('offline') } : result).then(resolve) };
    return query;
  } };
}

test('まとまりがなければ先頭ゼロを保持して返す', async () => {
  assert.deepEqual(await getJanGroup(dbFor([{ data: null }]), '0753459203170'), { jans: ['0753459203170'], failed: false });
});
test('まとまりを返し、読取失敗なら元の JAN に戻す', async () => {
  const jan = '0753459203170';
  const rows = [{ data: { group_id: 'g' } }, { data: { active: true } }, { data: [{ jan }, { jan: '4988755058858' }] }];
  assert.deepEqual(await getJanGroup(dbFor(rows), jan), { jans: [jan, '4988755058858'], failed: false });
  assert.deepEqual(await getJanGroup(dbFor(rows, true), jan), { jans: [jan], failed: true });
});

// @ts-ignore Node type stripping
import { getJanGroupMap } from '../lib/jan-groups.ts';
test('bulk groups are validated and failures fall back', async () => {
  const rows = [{jan:'0753459203170',group_id:'g'}, {jan:'4988755058858',group_id:'g'}, {jan:'1111111111111',group_id:'single'}];
  const fake = (error: boolean) => ({from: () => { const q: any = {select:()=>q,is:()=>q,eq:()=>q,order:()=>q,range:async()=>error ? {error: 'failed'} : {data: rows}}; return q; }});
  assert.deepEqual(await getJanGroupMap(fake(false)), new Map([[rows[0].jan,'g'],[rows[1].jan,'g']]));
  assert.deepEqual(await getJanGroupMap(fake(true)), new Map());
});

test('four pairs resolve in either direction', async () => {
  const pairs = [['0753459203170','4988755058858'],['4988755075435','0889523045879'],['0810074846288','4943508304934'],['0810074845359','4943508305016']];
  for (const pair of pairs) for (const jan of pair) {
    const rows = [{data:{group_id:'g'}},{data:{active:true}},{data:pair.map(jan=>({jan}))}];
    assert.deepEqual((await getJanGroup(dbFor(rows), jan)).jans, pair);
  }
});
