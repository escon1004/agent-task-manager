import type { PrismaService } from './prisma.service';

/**
 * Revoke keys and deactivate project agents that no longer belong to any project.
 * Personal agents (ownerId set) are deliberately left untouched.
 */
export async function revokeOrphanedProjectAgents(prisma: PrismaService, agentIds: string[]) {
  const ids = [...new Set(agentIds)];
  if (!ids.length) return;

  // Run after the membership/project deletion so this reflects the remaining projects.
  const projectAgents = await prisma.user.findMany({
    where: { id: { in: ids }, kind: 'agent', ownerId: null },
    select: { id: true },
  });
  if (!projectAgents.length) return;

  const projectAgentIds = projectAgents.map((agent) => agent.id);
  const memberships = await prisma.projectMember.findMany({
    where: { userId: { in: projectAgentIds } },
    select: { userId: true },
  });
  const withProjects = new Set(memberships.map((member) => member.userId));
  const orphanedIds = projectAgentIds.filter((id) => !withProjects.has(id));
  if (!orphanedIds.length) return;

  const now = new Date();
  await prisma.agentKey.updateMany({
    where: { userId: { in: orphanedIds }, revokedAt: null },
    data: { revokedAt: now },
  });
  await prisma.user.updateMany({
    where: { id: { in: orphanedIds }, kind: 'agent', ownerId: null },
    data: { status: 'inactive' },
  });
}
