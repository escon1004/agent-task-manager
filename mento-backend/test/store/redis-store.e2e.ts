import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Redis from 'ioredis';

import { RedisStore } from '../../src/store/redis-store';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:16379/3');
const store: any = new RedisStore(redis);

before(async () => {
  await store.flushAll();
});

beforeEach(async () => {
  await store.flushAll();
});

after(async () => {
  await store.flushAll();
  redis.disconnect();
});

async function workspace(name = 'W') {
  return store.workspace.create({ data: { name } });
}

async function user(workspaceId: string, email = 'user@example.com', name = 'User', color = '#ffffff') {
  return store.user.create({ data: { workspaceId, email, name, color } });
}

async function project(workspaceId: string, name = 'P') {
  return store.project.create({
    data: {
      workspaceId,
      name,
      mark: 'M',
      color: '#000000',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    },
  });
}

async function member(projectId: string, userId: string, role = 'admin') {
  return store.projectMember.create({ data: { projectId, userId, role } });
}

async function task(projectId: string, title = 'Task', assigneeId = 'assignee') {
  return store.task.create({
    data: {
      projectId,
      title,
      label: 'back',
      group: 'dev',
      assigneeId,
      startDate: '2026-01-01',
      endDate: '2026-01-02',
    },
  });
}

async function checklist(taskId: string, text = 'item', order = 1, assigneeId = 'assignee') {
  return store.checklistItem.create({
    data: { taskId, text, dueDate: '2026-01-01', assigneeId, order },
  });
}

async function base() {
  const w = await workspace();
  const u = await user(w.id);
  const p = await project(w.id);
  return { w, u, p };
}

async function expectCode(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: any) => {
    assert.equal(error.code, code);
    return true;
  });
}

test('create fills uuid id, createdAt Date, and defaults', async () => {
  const w = await workspace('W');
  assert.match(w.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.ok(w.createdAt instanceof Date);
  assert.ok(w.updatedAt instanceof Date);
  assert.equal(w.memoryEnabled, true);
  assert.equal(w.agentSettingsUpdatedAt, null);
});

test('create throws when a required field is missing', async () => {
  const w = await workspace();
  await assert.rejects(
    store.user.create({ data: { workspaceId: w.id, email: 'missing@example.com', name: 'Missing' } }),
    /color/,
  );
});

test('User.email unique conflict throws P2002', async () => {
  const { w } = await base();
  await user(w.id, 'duplicate@example.com', 'First');
  await expectCode(user(w.id, 'duplicate@example.com', 'Second'), 'P2002');
});

test('ProjectMember compound unique conflict throws P2002', async () => {
  const { p, u } = await base();
  await member(p.id, u.id, 'admin');
  await expectCode(member(p.id, u.id, 'viewer'), 'P2002');
});

test('findUnique finds a row by id', async () => {
  const { u } = await base();
  const found = await store.user.findUnique({ where: { id: u.id } });
  assert.equal(found.id, u.id);
  assert.equal(found.email, u.email);
});

test('findUnique finds a row by email', async () => {
  const { u } = await base();
  const found = await store.user.findUnique({ where: { email: u.email } });
  assert.equal(found.id, u.id);
});

test('findUnique finds a row by compound key', async () => {
  const { p, u } = await base();
  const m = await member(p.id, u.id);
  const found = await store.projectMember.findUnique({
    where: { projectId_userId: { projectId: p.id, userId: u.id } },
  });
  assert.equal(found.id, m.id);
});

test('findUnique returns null for a missing row', async () => {
  assert.equal(await store.user.findUnique({ where: { id: 'missing' } }), null);
});

test('findUniqueOrThrow throws P2025 for a missing row', async () => {
  await expectCode(store.user.findUniqueOrThrow({ where: { id: 'missing' } }), 'P2025');
});

test('findMany filters by scalar equality', async () => {
  const { w } = await base();
  await user(w.id, 'alpha@example.com', 'Alpha');
  await user(w.id, 'beta@example.com', 'Beta');
  const rows = await store.user.findMany({ where: { name: 'Alpha' } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Alpha');
});

test('findMany filters with in', async () => {
  const { w } = await base();
  await user(w.id, 'alpha@example.com', 'Alpha');
  await user(w.id, 'beta@example.com', 'Beta');
  await user(w.id, 'gamma@example.com', 'Gamma');
  const rows = await store.user.findMany({ where: { name: { in: ['Alpha', 'Gamma'] } } });
  assert.deepEqual(rows.map((row: any) => row.name).sort(), ['Alpha', 'Gamma']);
});

test('findMany filters with contains', async () => {
  const { w } = await base();
  await user(w.id, 'alpha@example.com', 'Alpha');
  await user(w.id, 'beta@example.com', 'Beta');
  const rows = await store.user.findMany({ where: { name: { contains: 'lph' } } });
  assert.deepEqual(rows.map((row: any) => row.name), ['Alpha']);
});

test('findMany applies orderBy', async () => {
  const { w } = await base();
  await user(w.id, 'charlie@example.com', 'Charlie');
  await user(w.id, 'alpha@example.com', 'Alpha');
  await user(w.id, 'bravo@example.com', 'Bravo');
  const rows = await store.user.findMany({ orderBy: { name: 'asc' } });
  assert.deepEqual(rows.map((row: any) => row.name), ['Alpha', 'Bravo', 'Charlie', 'User'].sort());
});

test('findMany applies skip and take', async () => {
  const { w } = await base();
  await user(w.id, 'charlie@example.com', 'Charlie');
  await user(w.id, 'alpha@example.com', 'Alpha');
  await user(w.id, 'bravo@example.com', 'Bravo');
  const rows = await store.user.findMany({ orderBy: { name: 'asc' }, skip: 1, take: 1 });
  assert.deepEqual(rows.map((row: any) => row.name), ['Bravo']);
});

test('findMany select returns only specified fields', async () => {
  const { u } = await base();
  const rows = await store.user.findMany({ where: { id: u.id }, select: { id: true, name: true } });
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['id', 'name']);
  assert.equal(rows[0].id, u.id);
});

test('findMany include loads a to-one relation', async () => {
  const { w, u } = await base();
  const rows = await store.user.findMany({ where: { id: u.id }, include: { workspace: true } });
  assert.equal(rows[0].workspace.id, w.id);
  assert.equal(rows[0].workspace.name, 'W');
});

test('findMany include loads a to-many relation', async () => {
  const { w, u } = await base();
  const rows = await store.workspace.findMany({ where: { id: w.id }, include: { users: true } });
  assert.equal(rows[0].users.length, 1);
  assert.equal(rows[0].users[0].id, u.id);
});

test('include applies nested where, orderBy, and take', async () => {
  const { p, u } = await base();
  await member(p.id, u.id, 'admin');
  const second = await user((await store.workspace.findUnique({ where: { id: p.workspaceId } })).id, 'second@example.com', 'Second');
  await member(p.id, second.id, 'member');
  const third = await user((await store.workspace.findUnique({ where: { id: p.workspaceId } })).id, 'third@example.com', 'Third');
  await member(p.id, third.id, 'viewer');
  const rows = await store.project.findMany({
    where: { id: p.id },
    include: { members: { where: { role: { in: ['admin', 'member'] } }, orderBy: { role: 'asc' }, take: 1 } },
  });
  assert.equal(rows[0].members.length, 1);
  assert.equal(rows[0].members[0].role, 'admin');
});

test('include _count select counts relations', async () => {
  const { p, u } = await base();
  await member(p.id, u.id);
  await task(p.id, 'Task', u.id);
  const row = await store.project.findUnique({
    where: { id: p.id },
    include: { _count: { select: { members: true, tasks: true } } },
  });
  assert.deepEqual(row._count, { members: 1, tasks: 1 });
});

test('count applies where', async () => {
  const { w } = await base();
  await user(w.id, 'second@example.com', 'Second');
  assert.equal(await store.user.count({ where: { workspaceId: w.id } }), 2);
});

test('findFirst applies filters and ordering', async () => {
  const { w } = await base();
  await user(w.id, 'bravo@example.com', 'Bravo');
  await user(w.id, 'alpha@example.com', 'Alpha');
  const row = await store.user.findFirst({ where: { name: { contains: 'a' } }, orderBy: { name: 'asc' } });
  assert.equal(row.name, 'Alpha');
});

test('update changes values and updatedAt', async () => {
  const { u } = await base();
  const previous = u.updatedAt.getTime();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const updated = await store.user.update({ where: { id: u.id }, data: { name: 'Updated' } });
  assert.equal(updated.name, 'Updated');
  assert.ok(updated.updatedAt instanceof Date);
  assert.ok(updated.updatedAt.getTime() > previous);
});

test('update supports increment', async () => {
  const { p, u } = await base();
  const t = await task(p.id, 'Task', u.id);
  const item = await checklist(t.id, 'item', 2, u.id);
  const updated = await store.checklistItem.update({ where: { id: item.id }, data: { order: { increment: 3 } } });
  assert.equal(updated.order, 5);
});

test('update releases an old unique value for a new create', async () => {
  const { w, u } = await base();
  await store.user.update({ where: { id: u.id }, data: { email: 'new@example.com' } });
  const recreated = await user(w.id, 'user@example.com', 'Recreated');
  assert.equal(recreated.email, 'user@example.com');
});

test('update of a missing row throws P2025', async () => {
  await expectCode(store.user.update({ where: { id: 'missing' }, data: { name: 'Missing' } }), 'P2025');
});

test('updateMany returns count and updates matching rows', async () => {
  const { w } = await base();
  await user(w.id, 'second@example.com', 'Second');
  const result = await store.user.updateMany({ where: { workspaceId: w.id }, data: { status: 'disabled' } });
  assert.deepEqual(result, { count: 2 });
  assert.equal(await store.user.count({ where: { workspaceId: w.id, status: 'disabled' } }), 2);
});

test('deleteMany returns count and deletes matching rows', async () => {
  const { w } = await base();
  await user(w.id, 'second@example.com', 'Second');
  const result = await store.user.deleteMany({ where: { workspaceId: w.id } });
  assert.deepEqual(result, { count: 2 });
  assert.equal(await store.user.count({ where: { workspaceId: w.id } }), 0);
});

test('upsert creates when no row exists', async () => {
  const { w } = await base();
  const row = await store.user.upsert({
    where: { email: 'new@example.com' },
    create: { workspaceId: w.id, email: 'new@example.com', name: 'New', color: '#ffffff' },
    update: { name: 'Ignored' },
  });
  assert.equal(row.name, 'New');
  assert.equal(await store.user.count({ where: { email: 'new@example.com' } }), 1);
});

test('upsert updates when a row exists', async () => {
  const { u } = await base();
  const row = await store.user.upsert({
    where: { email: u.email },
    create: { workspaceId: u.workspaceId, email: 'unused@example.com', name: 'Unused', color: '#ffffff' },
    update: { name: 'Updated' },
  });
  assert.equal(row.id, u.id);
  assert.equal(row.name, 'Updated');
  assert.equal(await store.user.count({ where: { workspaceId: u.workspaceId } }), 1);
});

test('delete cascades Project to ProjectMember', async () => {
  const { p, u } = await base();
  const m = await member(p.id, u.id);
  await store.project.delete({ where: { id: p.id } });
  assert.equal(await store.project.findUnique({ where: { id: p.id } }), null);
  assert.equal(await store.projectMember.findUnique({ where: { id: m.id } }), null);
});

test('delete cascades Task to ChecklistItem', async () => {
  const { p, u } = await base();
  const t = await task(p.id, 'Task', u.id);
  const item = await checklist(t.id, 'item', 1, u.id);
  await store.task.delete({ where: { id: t.id } });
  assert.equal(await store.task.findUnique({ where: { id: t.id } }), null);
  assert.equal(await store.checklistItem.findUnique({ where: { id: item.id } }), null);
});

test('nested create creates child rows', async () => {
  const { w, u } = await base();
  const p = await store.project.create({
    data: {
      workspaceId: w.id,
      name: 'Nested',
      mark: 'N',
      color: '#000000',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
      members: { create: [{ userId: u.id, role: 'admin' }] },
    },
  });
  const members = await store.projectMember.findMany({ where: { projectId: p.id } });
  assert.equal(members.length, 1);
  assert.equal(members[0].userId, u.id);
  assert.equal(members[0].role, 'admin');
});

test('$transaction array returns a result array', async () => {
  const results = await store.$transaction([
    store.workspace.create({ data: { name: 'A' } }),
    store.workspace.create({ data: { name: 'B' } }),
  ]);
  assert.equal(results.length, 2);
  assert.deepEqual(results.map((row: any) => row.name).sort(), ['A', 'B']);
});

test('$transaction callback returns its return value', async () => {
  const result = await store.$transaction(async (tx: any) => {
    await tx.workspace.create({ data: { name: 'Callback' } });
    return 'callback-result';
  });
  assert.equal(result, 'callback-result');
  assert.equal(await store.workspace.count({ where: { name: 'Callback' } }), 1);
});

test('each write increments store.seq by one', async () => {
  const before = await store.seq();
  await store.workspace.create({ data: { name: 'Sequence' } });
  assert.equal(await store.seq(), before + 1);
});
