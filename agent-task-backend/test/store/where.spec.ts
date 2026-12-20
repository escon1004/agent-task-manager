import test from 'node:test';
import assert from 'node:assert/strict';

import { model, type ModelMeta, type Row } from '../../src/store/meta';
import { matchWhere, sortRows, type RelResolver } from '../../src/store/where';

const rel: RelResolver = async (_m, row, field) => {
  const value = row[field.name];
  return field.isList ? value ?? [] : value ?? null;
};

const matches = (row: Row, where: any, m: ModelMeta = model('Task')) => matchWhere(m, row, where, rel);

const task = (overrides: Row = {}): Row => ({
  id: 'task-1',
  projectId: 'project-1',
  title: 'Alpha Task',
  description: 'Hello world',
  label: 'back',
  group: 'dev',
  status: 'todo',
  priority: 'high',
  assigneeId: 'user-1',
  startDate: '2026-01-01',
  endDate: '2026-01-10',
  expectedEndDate: null,
  boardOrder: 1,
  searchText: 'alpha task',
  createdById: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-02T00:00:00.000Z'),
  ...overrides,
});

const project = (overrides: Row = {}): Row => ({
  id: 'project-1',
  workspaceId: 'workspace-1',
  name: 'Alpha Project',
  description: 'project description',
  ...overrides,
});

const member = (overrides: Row = {}): Row => ({
  id: 'member-1',
  projectId: 'project-1',
  userId: 'user-1',
  role: 'admin',
  ...overrides,
});

test('scalar equality matches equal values and rejects different values', async () => {
  assert.equal(await matches(task(), { title: 'Alpha Task' }), true);
  assert.equal(await matches(task(), { title: 'Other' }), false);
});

test('scalar null equality matches null and undefined', async () => {
  assert.equal(await matches(task({ expectedEndDate: null }), { expectedEndDate: null }), true);
  assert.equal(await matches(task({ expectedEndDate: undefined }), { expectedEndDate: null }), true);
  assert.equal(await matches(task({ expectedEndDate: '2026-01-01' }), { expectedEndDate: null }), false);
});

test('Date equality compares timestamps', async () => {
  const date = new Date('2026-01-01T00:00:00.000Z');
  assert.equal(await matches(task({ createdAt: date }), { createdAt: new Date(date) }), true);
  assert.equal(await matches(task({ createdAt: date }), { createdAt: new Date('2026-01-03T00:00:00.000Z') }), false);
});

test('equals operator matches and rejects', async () => {
  assert.equal(await matches(task(), { status: { equals: 'todo' } }), true);
  assert.equal(await matches(task(), { status: { equals: 'done' } }), false);
});

test('not value matches different values and rejects equal values', async () => {
  assert.equal(await matches(task(), { status: { not: 'done' } }), true);
  assert.equal(await matches(task(), { status: { not: 'todo' } }), false);
});

test('not value excludes null rows', async () => {
  assert.equal(await matches(task({ expectedEndDate: null }), { expectedEndDate: { not: '2026-01-01' } }), false);
  assert.equal(await matches(task({ expectedEndDate: '2026-01-02' }), { expectedEndDate: { not: '2026-01-01' } }), true);
});

test('not nested operator negates the nested filter', async () => {
  assert.equal(await matches(task({ boardOrder: 3 }), { boardOrder: { not: { gt: 5 } } }), true);
  assert.equal(await matches(task({ boardOrder: 8 }), { boardOrder: { not: { gt: 5 } } }), false);
});

test('in matches listed values and rejects unlisted values', async () => {
  assert.equal(await matches(task(), { status: { in: ['todo', 'review'] } }), true);
  assert.equal(await matches(task(), { status: { in: ['done', 'review'] } }), false);
});

test('notIn matches unlisted values and rejects listed values', async () => {
  assert.equal(await matches(task(), { status: { notIn: ['done', 'review'] } }), true);
  assert.equal(await matches(task(), { status: { notIn: ['todo', 'review'] } }), false);
});

test('lt compares numbers in both directions', async () => {
  assert.equal(await matches(task({ boardOrder: 2 }), { boardOrder: { lt: 3 } }), true);
  assert.equal(await matches(task({ boardOrder: 3 }), { boardOrder: { lt: 3 } }), false);
});

test('lte includes the boundary', async () => {
  assert.equal(await matches(task({ boardOrder: 3 }), { boardOrder: { lte: 3 } }), true);
  assert.equal(await matches(task({ boardOrder: 4 }), { boardOrder: { lte: 3 } }), false);
});

test('gt compares numbers in both directions', async () => {
  assert.equal(await matches(task({ boardOrder: 4 }), { boardOrder: { gt: 3 } }), true);
  assert.equal(await matches(task({ boardOrder: 3 }), { boardOrder: { gt: 3 } }), false);
});

test('gte includes the boundary', async () => {
  assert.equal(await matches(task({ boardOrder: 3 }), { boardOrder: { gte: 3 } }), true);
  assert.equal(await matches(task({ boardOrder: 2 }), { boardOrder: { gte: 3 } }), false);
});

test('string ordering uses lexical comparison', async () => {
  assert.equal(await matches(task({ title: 'Alpha' }), { title: { lt: 'Beta' } }), true);
  assert.equal(await matches(task({ title: 'Beta' }), { title: { gt: 'Alpha' } }), true);
  assert.equal(await matches(task({ title: 'Alpha' }), { title: { gt: 'Beta' } }), false);
});

test('Date range operators compare Date values', async () => {
  const row = task({ createdAt: new Date('2026-01-02T00:00:00.000Z') });
  assert.equal(await matches(row, { createdAt: { gte: new Date('2026-01-02T00:00:00.000Z'), lt: new Date('2026-01-03T00:00:00.000Z') } }), true);
  assert.equal(await matches(row, { createdAt: { lt: new Date('2026-01-02T00:00:00.000Z') } }), false);
});

test('contains matches substrings and rejects missing substrings', async () => {
  assert.equal(await matches(task(), { title: { contains: 'pha' } }), true);
  assert.equal(await matches(task(), { title: { contains: 'beta' } }), false);
});

test('startsWith matches prefixes and rejects other values', async () => {
  assert.equal(await matches(task(), { title: { startsWith: 'Alpha' } }), true);
  assert.equal(await matches(task(), { title: { startsWith: 'Task' } }), false);
});

test('endsWith matches suffixes and rejects other values', async () => {
  assert.equal(await matches(task(), { title: { endsWith: 'Task' } }), true);
  assert.equal(await matches(task(), { title: { endsWith: 'Alpha' } }), false);
});

test('insensitive contains ignores case', async () => {
  assert.equal(await matches(task(), { title: { contains: 'ALPHA', mode: 'insensitive' } }), true);
  assert.equal(await matches(task(), { title: { contains: 'BETA', mode: 'insensitive' } }), false);
});

test('insensitive startsWith and endsWith ignore case', async () => {
  assert.equal(await matches(task(), { title: { startsWith: 'alpha', mode: 'insensitive' } }), true);
  assert.equal(await matches(task(), { title: { endsWith: 'TASK', mode: 'insensitive' } }), true);
  assert.equal(await matches(task(), { title: { startsWith: 'beta', mode: 'insensitive' } }), false);
});

test('null fields do not satisfy range, string, or in operators', async () => {
  const row = task({ expectedEndDate: null });
  assert.equal(await matches(row, { expectedEndDate: { lt: '2026-01-01' } }), false);
  assert.equal(await matches(row, { expectedEndDate: { gt: '2026-01-01' } }), false);
  assert.equal(await matches(row, { expectedEndDate: { contains: '2026' } }), false);
  assert.equal(await matches(row, { expectedEndDate: { in: ['2026-01-01'] } }), false);
});

test('AND object requires every condition', async () => {
  assert.equal(await matches(task(), { AND: { status: 'todo', priority: 'high' } }), true);
  assert.equal(await matches(task(), { AND: { status: 'todo', priority: 'low' } }), false);
});

test('AND array requires every condition', async () => {
  assert.equal(await matches(task(), { AND: [{ status: 'todo' }, { boardOrder: { gte: 1 } }] }), true);
  assert.equal(await matches(task(), { AND: [{ status: 'done' }, { boardOrder: { gte: 1 } }] }), false);
});

test('OR matches any condition', async () => {
  assert.equal(await matches(task(), { OR: [{ status: 'done' }, { priority: 'high' }] }), true);
  assert.equal(await matches(task(), { OR: [{ status: 'done' }, { priority: 'low' }] }), false);
});

test('OR empty array is false', async () => {
  assert.equal(await matches(task(), { OR: [] }), false);
});

test('NOT object rejects a matching condition', async () => {
  assert.equal(await matches(task(), { NOT: { status: 'done' } }), true);
  assert.equal(await matches(task(), { NOT: { status: 'todo' } }), false);
});

test('NOT array requires all conditions to be false', async () => {
  assert.equal(await matches(task(), { NOT: [{ status: 'done' }, { priority: 'low' }] }), true);
  assert.equal(await matches(task(), { NOT: [{ status: 'done' }, { priority: 'high' }] }), false);
});

test('compound unique key matches all fields', async () => {
  const row = member();
  assert.equal(await matches(row, { projectId_userId: { projectId: 'project-1', userId: 'user-1' } }, model('ProjectMember')), true);
});

test('compound unique key rejects a different field', async () => {
  const row = member();
  assert.equal(await matches(row, { projectId_userId: { projectId: 'project-1', userId: 'user-2' } }, model('ProjectMember')), false);
});

test('unknown where keys throw', async () => {
  await assert.rejects(() => matches(task(), { unknownField: 'x' }), /unknown key/);
});

test('unknown scalar operators throw', async () => {
  await assert.rejects(() => matches(task(), { title: { like: 'Alpha' } }), /unknown scalar operator/);
});

test('to-many some matches one related row', async () => {
  const row = task({ checklist: [{ done: false }, { done: true }] });
  assert.equal(await matches(row, { checklist: { some: { done: true } } }), true);
  assert.equal(await matches(row, { checklist: { some: { done: 'missing' } } }), false);
});

test('to-many none matches only when no related row matches', async () => {
  const row = task({ checklist: [{ done: false }, { done: true }] });
  assert.equal(await matches(row, { checklist: { none: { done: 'missing' } } }), true);
  assert.equal(await matches(row, { checklist: { none: { done: true } } }), false);
});

test('to-many every requires every related row to match', async () => {
  const row = task({ checklist: [{ done: true }, { done: true }] });
  assert.equal(await matches(row, { checklist: { every: { done: true } } }), true);
  assert.equal(await matches(task({ checklist: [{ done: true }, { done: false }] }), { checklist: { every: { done: true } } }), false);
});

test('to-many every and none treat an empty list correctly', async () => {
  const row = task({ checklist: [] });
  assert.equal(await matches(row, { checklist: { every: { done: true } } }), true);
  assert.equal(await matches(row, { checklist: { none: { done: true } } }), true);
  assert.equal(await matches(row, { checklist: { some: { done: true } } }), false);
});

test('to-one is matches related rows', async () => {
  const row = task({ project: project() });
  assert.equal(await matches(row, { project: { is: { name: 'Alpha Project' } } }), true);
  assert.equal(await matches(row, { project: { is: { name: 'Other' } } }), false);
});

test('to-one bare object is shorthand for is', async () => {
  const row = task({ project: project() });
  assert.equal(await matches(row, { project: { name: 'Alpha Project' } }), true);
  assert.equal(await matches(row, { project: { name: 'Other' } }), false);
});

test('to-one is null matches only missing relations', async () => {
  assert.equal(await matches(task({ project: null }), { project: { is: null } }), true);
  assert.equal(await matches(task({ project: project() }), { project: { is: null } }), false);
});

test('to-one isNot null matches only present relations', async () => {
  assert.equal(await matches(task({ project: project() }), { project: { isNot: null } }), true);
  assert.equal(await matches(task({ project: null }), { project: { isNot: null } }), false);
});

test('to-one isNot condition rejects matching relations', async () => {
  const row = task({ project: project() });
  assert.equal(await matches(row, { project: { isNot: { name: 'Other' } } }), true);
  assert.equal(await matches(row, { project: { isNot: { name: 'Alpha Project' } } }), false);
  assert.equal(await matches(task({ project: null }), { project: { isNot: { name: 'Other' } } }), false);
});

test('sortRows applies multiple keys in order', () => {
  const rows = [
    task({ id: 'a', boardOrder: 1, title: 'Alpha' }),
    task({ id: 'b', boardOrder: 1, title: 'Beta' }),
    task({ id: 'c', boardOrder: 0, title: 'Zulu' }),
  ];
  const sorted = sortRows(model('Task'), rows, [{ boardOrder: 'asc' }, { title: 'desc' }]);
  assert.deepEqual(sorted.map((row) => row.id), ['c', 'b', 'a']);
});

test('sortRows supports desc', () => {
  const rows = [task({ id: 'a', boardOrder: 1 }), task({ id: 'b', boardOrder: 3 }), task({ id: 'c', boardOrder: 2 })];
  assert.deepEqual(sortRows(model('Task'), rows, { boardOrder: 'desc' }).map((row) => row.id), ['b', 'c', 'a']);
});

test('sortRows defaults nulls first for asc and last for desc', () => {
  const rows = [task({ id: 'null', boardOrder: null }), task({ id: 'two', boardOrder: 2 }), task({ id: 'one', boardOrder: 1 })];
  assert.deepEqual(sortRows(model('Task'), rows, { boardOrder: 'asc' }).map((row) => row.id), ['null', 'one', 'two']);
  assert.deepEqual(sortRows(model('Task'), rows, { boardOrder: 'desc' }).map((row) => row.id), ['two', 'one', 'null']);
});

test('sortRows supports explicit nulls first and last', () => {
  const rows = [task({ id: 'null', boardOrder: null }), task({ id: 'two', boardOrder: 2 }), task({ id: 'one', boardOrder: 1 })];
  assert.deepEqual(sortRows(model('Task'), rows, { boardOrder: { sort: 'desc', nulls: 'first' } }).map((row) => row.id), ['null', 'two', 'one']);
  assert.deepEqual(sortRows(model('Task'), rows, { boardOrder: { sort: 'asc', nulls: 'last' } }).map((row) => row.id), ['one', 'two', 'null']);
});

test('sortRows is stable for equal values', () => {
  const rows = [task({ id: 'first', boardOrder: 1 }), task({ id: 'second', boardOrder: 1 }), task({ id: 'third', boardOrder: 1 })];
  assert.deepEqual(sortRows(model('Task'), rows, { boardOrder: 'asc' }).map((row) => row.id), ['first', 'second', 'third']);
});

test('sortRows does not mutate the original array', () => {
  const rows = [task({ id: 'a', boardOrder: 2 }), task({ id: 'b', boardOrder: 1 })];
  const snapshot = [...rows];
  const sorted = sortRows(model('Task'), rows, { boardOrder: 'asc' });
  assert.deepEqual(rows, snapshot);
  assert.notEqual(sorted, rows);
  assert.deepEqual(sorted.map((row) => row.id), ['b', 'a']);
});

test('sortRows compares Date values by timestamp', () => {
  const rows = [
    task({ id: 'later', createdAt: new Date('2026-01-03T00:00:00.000Z') }),
    task({ id: 'earlier', createdAt: new Date('2026-01-01T00:00:00.000Z') }),
  ];
  assert.deepEqual(sortRows(model('Task'), rows, { createdAt: 'asc' }).map((row) => row.id), ['earlier', 'later']);
});
