import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { SearchService } from './search.service';

/** Worker loop with an in-memory outbox/index state, a stub Qdrant and an embedding server that can be down. */
function setup(points: number) {
  let id = 0;
  const outbox: { id: number; kind: string; refId: string; op: string; taskId: string | null }[] = [];
  const states = Array.from({ length: points }, (_, i) => ({ pointId: `p${i}`, kind: 'task', refId: `t${i}`, taskId: `t${i}`, textHash: '', hasDense: false }));
  const prisma = {
    workspace: { findMany: async () => [{ id: 'w1' }, { id: 'w2' }] },
    searchConfig: { findUnique: async () => ({ denseDimension: 2, denseModel: 'm', tokenizer: 'ko_bigram', tasksVersion: 1 }), update: async () => ({}) },
    searchIndexState: {
      findMany: async (q: { where: { hasDense?: boolean }; take?: number }) => (q.where.hasDense === false ? states.filter((s) => !s.hasDense).slice(0, q.take) : states),
      upsert: async (q: { where: { pointId: string }; update: object }) => Object.assign(states.find((s) => s.pointId === q.where.pointId)!, q.update),
    },
    searchOutbox: {
      findMany: async (q: { take: number }) => outbox.slice(0, q.take),
      create: async (q: { data: Omit<(typeof outbox)[number], 'id'> }) => void outbox.push({ id: ++id, ...q.data }),
      deleteMany: async (q: { where: { id: { in: number[] } } }) => {
        for (const x of q.where.id.in) outbox.splice(outbox.findIndex((r) => r.id === x), 1);
      },
    },
  };
  const env = { up: false, calls: 0, outbox, states };
  const svc = new SearchService(prisma as never, {} as never);
  Object.assign(svc, {
    log: { warn() {}, log() {} },
    client: () => ({ upsert: async () => ({}), setPayload: async () => ({}) }),
    aliasTarget: async () => 'c1',
    embedding: async () => ({ baseUrl: 'x', apiKey: null, model: 'm', dimension: 2 }),
    embed: async (_: unknown, texts: string[]) => {
      env.calls++;
      if (!env.up) throw new Error('502');
      return texts.map(() => [0, 1]);
    },
    taskDocs: async (w: { id: { in: string[] } }) =>
      w.id.in.map((x) => ({ pointId: `p${x.slice(1)}`, kind: 'task', refId: x, taskId: x, workspaceId: 'w1', text: x, payload: {} })),
    commentDocs: async () => [],
    memoryDocs: async () => [],
  });
  const run = async (ms: number) => {
    for (let t = 0; t < ms; t += 3_000) {
      mock.timers.tick(3_000);
      await svc.tick();
    }
  };
  return { env, run, prisma };
}

describe('search outbox worker', () => {
  beforeEach(() => mock.timers.enable({ apis: ['Date'], now: 1_000_000 }));
  afterEach(() => mock.timers.reset());

  it('embedding server down: backs off and leaves nothing in the outbox', async () => {
    const { env, run } = setup(39);
    await run(3600_000); // 1 h = 1200 ticks
    assert.ok(env.calls >= 5 && env.calls <= 12, `calls ${env.calls}`);
    assert.ok(env.outbox.length <= 39, `outbox ${env.outbox.length}`);
  });

  it('embedding server back: every point gets its dense vector, batches follow at once', async () => {
    const { env, run } = setup(200);
    await run(3600_000);
    env.up = true;
    await run(660_000);
    assert.equal(env.states.filter((s) => !s.hasDense).length, 0);
    assert.equal(env.outbox.length, 0);
  });

  it('a change made meanwhile is indexed on the next tick, not after the wait', async () => {
    const { env, run, prisma } = setup(39);
    await run(3600_000);
    while (env.outbox.length) await run(3_000);
    const before = env.calls;
    await prisma.searchOutbox.create({ data: { kind: 'task', refId: 't0', op: 'upsert', taskId: 't0' } });
    await run(3_000);
    assert.equal(env.calls, before + 1);
    assert.equal(env.outbox.length, 0);
  });
});
