/**
 * Redis ↔ Postgres sync against real services. Needs a Redis and a migrated Postgres:
 *   REDIS_URL=redis://localhost:16379/1 PG_DATABASE_URL=postgresql://... DATABASE_URL=file:<seeded sqlite> npx tsx --test test/sync/sync.e2e.ts
 * Wipes ch:{agent-task}:* in that Redis DB and every Agent Task Manager table in that Postgres.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Redis from 'ioredis';
import { PrismaClient } from '@prisma/client';
import { RedisStore } from '../../src/store/redis-store';
import { StoreSync } from '../../src/sync/sync';
import { models } from '../../src/store/meta';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaClient: PgClient } = require('.prisma/pg-client');

const redis = new Redis(process.env.REDIS_URL!);
const store: any = new RedisStore(redis);
const pg = new PgClient();
const sqlite = new PrismaClient();

async function pgCounts() {
  const out: Record<string, number> = {};
  for (const n of models().keys()) out[n] = await pg[n[0].toLowerCase() + n.slice(1)].count();
  return out;
}
async function redisCounts() {
  const out: Record<string, number> = {};
  for (const [n, m] of models()) out[n] = (await store.allPks(m)).length;
  return out;
}

test('first start: SQLite → Redis → Postgres, then write-behind, then Redis loss', async (t) => {
  t.after(async () => {
    redis.disconnect();
    await pg.$disconnect();
    await sqlite.$disconnect();
  });
  await store.flushAll();
  await pg.persistCursor.deleteMany({});
  const sync = new StoreSync(store, pg);

  // 1) both empty → loads the SQLite file and copies it to Postgres
  assert.equal(await sync.load(sqlite), 'sqlite');
  const r0 = await redisCounts();
  assert.ok(r0.Task > 10);
  assert.deepEqual(await pgCounts(), r0);
  assert.equal(await sync.pgCursor(), 0);

  // 2) writes through the store reach Postgres in order (create, update, composite-key delete, cascade)
  const u = await store.user.findUnique({ where: { email: 'haneul@example.com' } });
  const p = await store.project.findFirst({ where: { name: '모바일 앱 리뉴얼' } });
  const task = await store.task.create({ data: { projectId: p.id, title: 'sync e2e', label: 'back', group: 'dev', status: 'todo', priority: 'high', assigneeId: u.id, createdById: u.id, startDate: '2026-12-06', endDate: '2026-12-08' } });
  await store.task.update({ where: { id: task.id }, data: { title: 'sync e2e (2)', boardOrder: 7.5 } });
  await store.checklistItem.create({ data: { taskId: task.id, text: 'child', order: 0, dueDate: '2026-12-07', assigneeId: u.id } });
  const rp = await store.rolePermission.findFirst({});
  await store.rolePermission.delete({ where: { projectId_role_permission: { projectId: rp.projectId, role: rp.role, permission: rp.permission } } });
  let n = 0;
  while ((await sync.step(0)) > 0) n++;
  assert.ok(n >= 1);
  assert.equal(await sync.pgCursor(), await store.seq());
  const pt = await pg.task.findUnique({ where: { id: task.id }, include: { checklist: true } });
  assert.equal(pt.title, 'sync e2e (2)');
  assert.equal(pt.boardOrder, 7.5);
  assert.equal(pt.startDate, '2026-12-06');
  assert.ok(pt.createdAt instanceof Date);
  assert.equal(pt.checklist.length, 1);
  assert.equal(await pg.rolePermission.count({ where: { projectId: rp.projectId, role: rp.role, permission: rp.permission } }), 0);

  await store.task.delete({ where: { id: task.id } }); // store cascades the checklist item
  while ((await sync.step(0)) > 0);
  assert.equal(await pg.task.count({ where: { id: task.id } }), 0);
  assert.equal(await pg.checklistItem.count({ where: { taskId: task.id } }), 0);
  assert.deepEqual(await pgCounts(), await redisCounts());

  // 3) Redis lost → reload from Postgres with the same seq; new writes continue the sequence
  const seq = await store.seq();
  await store.flushAll();
  const sync2 = new StoreSync(store, pg);
  assert.equal(await sync2.load(sqlite), 'postgres');
  assert.equal(await store.seq(), seq);
  assert.deepEqual(await redisCounts(), await pgCounts());
  await store.notification.create({ data: { userId: u.id, type: 'agent_nudge', text: 'after reload' } });
  assert.equal(await sync2.step(0), 1);
  assert.equal(await sync2.pgCursor(), seq + 1);

  // 4) restart with Redis intact → trusts Redis
  assert.equal(await new StoreSync(store, pg).load(sqlite), 'redis');
  await sync2.stop(1000);
});
