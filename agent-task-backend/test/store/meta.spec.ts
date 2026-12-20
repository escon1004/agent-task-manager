import test from 'node:test';
import assert from 'node:assert/strict';

import { fromHash, model, pkOf, toHash, type Row } from '../../src/store/meta';

function hashToObject(hash: string[]): Record<string, string> {
  const row: Record<string, string> = {};
  for (let i = 0; i < hash.length; i += 2) {
    row[hash[i]] = hash[i + 1];
  }
  return row;
}

test('Task row round trip preserves scalar values and omits null fields', () => {
  const task = model('Task');
  const row: Row = {
    id: 'task-1',
    projectId: 'project-1',
    title: 'Test task',
    description: 'A task for the metadata tests',
    label: 'back',
    group: 'dev',
    status: 'todo',
    priority: 'high',
    assigneeId: 'user-1',
    startDate: '2026-12-21',
    endDate: '2026-12-22',
    expectedEndDate: null,
    boardOrder: 1.25,
    searchText: 'test task',
    createdById: 'user-1',
    createdAt: new Date('2026-12-21T00:00:00.000Z'),
    updatedAt: new Date('2026-12-21T01:00:00.000Z'),
  };

  const hash = toHash(task, row);
  assert.equal(hash.includes('expectedEndDate'), false);

  const restored = fromHash(task, hashToObject(hash));
  assert.deepEqual(restored, row);
  assert.equal(typeof restored?.boardOrder, 'number');
  assert.ok(restored?.createdAt instanceof Date);
});

test('Workspace Boolean values round trip as 1 and 0', () => {
  const workspace = model('Workspace');

  for (const value of [true, false]) {
    const hash = toHash(workspace, { memoryEnabled: value });
    const restored = fromHash(workspace, hashToObject(hash));

    assert.equal(hash[hash.indexOf('memoryEnabled') + 1], value ? '1' : '0');
    assert.equal(restored?.memoryEnabled, value);
  }
});

test('SearchOutbox Int values round trip as numbers', () => {
  const searchOutbox = model('SearchOutbox');
  const hash = toHash(searchOutbox, { id: 42, attempts: 3 });
  const restored = fromHash(searchOutbox, hashToObject(hash));

  assert.equal(hash[hash.indexOf('id') + 1], '42');
  assert.equal(hash[hash.indexOf('attempts') + 1], '3');
  assert.equal(restored?.id, 42);
  assert.equal(restored?.attempts, 3);
  assert.equal(typeof restored?.id, 'number');
  assert.equal(typeof restored?.attempts, 'number');
});

test('fromHash returns null for empty and null hashes', () => {
  const task = model('Task');

  assert.equal(fromHash(task, {}), null);
  assert.equal(fromHash(task, null), null);
});

test('pkOf uses single and composite primary key order', () => {
  assert.equal(pkOf(model('Task'), { id: 'task-1' }), 'task-1');
  assert.equal(
    pkOf(model('RolePermission'), {
      projectId: 'project-1',
      role: 'admin',
      permission: 'tasks:update',
    }),
    'project-1|admin|tasks:update',
  );
});

test('Task model metadata includes projectId in indexed fields', () => {
  assert.ok(model('Task').indexed.includes('projectId'));
});
