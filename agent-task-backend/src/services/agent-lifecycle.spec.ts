import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { revokeOrphanedProjectAgents } from './agent-lifecycle';
import type { PrismaService } from './prisma.service';

function fixture(projectAgentIds: string[], memberships: string[]) {
  const calls: { keys?: any; users?: any } = {};
  const prisma = {
    user: {
      findMany: async () => projectAgentIds.map((id) => ({ id })),
      updateMany: async (args: any) => {
        calls.users = args;
        return { count: args.data ? 1 : 0 };
      },
    },
    projectMember: {
      findMany: async () => memberships.map((userId) => ({ userId })),
    },
    agentKey: {
      updateMany: async (args: any) => {
        calls.keys = args;
        return { count: 1 };
      },
    },
  } as unknown as PrismaService;
  return { prisma, calls };
}

describe('revokeOrphanedProjectAgents', () => {
  it('revokes keys and deactivates a project agent with no remaining memberships', async () => {
    const { prisma, calls } = fixture(['agent-1'], []);
    await revokeOrphanedProjectAgents(prisma, ['agent-1']);
    assert.deepEqual(calls.keys?.where, { userId: { in: ['agent-1'] }, revokedAt: null });
    assert.ok(calls.keys?.data.revokedAt instanceof Date);
    assert.deepEqual(calls.users?.where, { id: { in: ['agent-1'] }, kind: 'agent', ownerId: null });
    assert.deepEqual(calls.users?.data, { status: 'inactive' });
  });

  it('leaves an agent with another project membership active', async () => {
    const { prisma, calls } = fixture(['agent-1'], ['agent-1']);
    await revokeOrphanedProjectAgents(prisma, ['agent-1']);
    assert.equal(calls.keys, undefined);
    assert.equal(calls.users, undefined);
  });

  it('only revokes orphaned project agents and ignores personal agents', async () => {
    const { prisma, calls } = fixture(['agent-1', 'agent-2'], ['agent-2']);
    await revokeOrphanedProjectAgents(prisma, ['agent-1', 'agent-2', 'personal-agent']);
    assert.deepEqual(calls.keys?.where.userId, { in: ['agent-1'] });
    assert.deepEqual(calls.users?.where.id, { in: ['agent-1'] });
  });
});
