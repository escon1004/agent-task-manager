import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { ChannelMessage } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AGENT_KEY_PREFIX, CurrentUser, hashAgentKey, type AuthUser } from '../common/auth';
import { STATUS_LABEL, TASK_STATUSES, type TaskStatus } from '../common/enums';
import { Errors } from '../common/errors';
import { ts } from '../common/dates';
import { Doc, zp } from '../common/zod';
import { AccessService } from '../services/access.service';
import { ActivityService, actorLabel } from '../services/activity.service';
import { EventsService } from '../services/events.service';
import { NotificationsService } from '../services/notifications.service';
import { PrismaService } from '../services/prisma.service';
import { TaskQueryService } from '../services/task-query.service';
import { OutboxService } from '../search/outbox.service';

/**
 * A2A channel (docs/A2A_DESIGN.md): agents are users with kind=agent and an AgentKey. They talk in a project channel
 * or a task thread; messages with a recipient form that recipient's inbox (toId + readAt), like Agora's a2a_inbox.
 */
const KINDS = ['message', 'assign', 'accept', 'progress', 'result', 'reject', 'done'] as const;
type Kind = (typeof KINDS)[number];
/** Default task status after a report. undefined = keep. */
const NEXT_STATUS: Partial<Record<Kind, TaskStatus>> = { accept: 'progress', result: 'review', reject: 'todo', done: 'done' };
const AGENT_COLORS = ['#7c5cff', '#0ea5e9', '#f97316', '#10b981', '#ef4444'];

const RegisterAgent = z.object({
  name: z.string().trim().min(1).max(40),
  handle: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,30}$/).optional().describe('lowercase id; default from name'),
  job: z.string().trim().max(40).default('AI 에이전트'),
  role: z.enum(['manager', 'member']).default('member'),
});
const RegisterMyAgent = z.object({
  name: z.string().trim().min(1).max(40),
  handle: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,30}$/).optional(),
  job: z.string().trim().max(40).default('AI 에이전트'),
});
const JoinProject = z.object({ projectId: z.string().min(1) });
const PatchAgent = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  job: z.string().trim().max(40).optional(),
  role: z.enum(['manager', 'member', 'viewer']).optional().describe('project role (project endpoint only)'),
});
const PostMessage = z.object({
  taskId: z.string().optional(),
  toId: z.string().optional().describe('recipient user/agent id (goes to their inbox)'),
  kind: z.enum(KINDS).default('message'),
  body: z.string().trim().min(1).max(8000),
});
const Assign = z.object({ toId: z.string().min(1), body: z.string().trim().min(1).max(8000) });
const Report = z.object({
  kind: z.enum(['accept', 'progress', 'result', 'reject', 'done', 'message']),
  body: z.string().trim().min(1).max(8000),
  status: z.enum(TASK_STATUSES).optional().describe('override the default status change'),
  toId: z.string().optional().describe('default: whoever assigned the task'),
});
const InboxQuery = z.object({ peek: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(20) });
const ChannelQuery = z.object({ taskId: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });

@ApiTags('a2a')
@ApiBearerAuth()
@Controller()
export class A2aController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly activity: ActivityService,
    private readonly events: EventsService,
    private readonly notifications: NotificationsService,
    private readonly tasks: TaskQueryService,
    private readonly outbox: OutboxService,
  ) {}

  // ---------------------------------------------------------------- agents
  @Post('projects/:projectId/agents')
  @Doc({ summary: 'A2A 에이전트 등록 + 키 발급 (키는 이 응답에서 한 번만 보여요)', permission: 'member.invite', body: RegisterAgent })
  async register(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Body(zp(RegisterAgent)) body: z.infer<typeof RegisterAgent>) {
    await this.access.require(u, projectId, 'member.invite');
    const handle = body.handle ?? (body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `agent-${randomBytes(3).toString('hex')}`);
    // an agent belongs to one workspace: the handle is unique per workspace, never shared across them
    const email = `${handle}.${u.workspaceId.slice(0, 8)}@agents.agent-task.local`;
    let agent =
      (await this.prisma.user.findUnique({ where: { email } })) ??
      (await this.prisma.user.findFirst({ where: { email: `${handle}@agents.agent-task.local`, workspaceId: u.workspaceId } })); // registered before the scoped form
    if (agent && (agent.kind !== 'agent' || agent.workspaceId !== u.workspaceId)) throw Errors.validation('이미 쓰이는 이름이에요', [{ field: 'handle', reason: 'TAKEN' }]);
    agent ??= await this.prisma.user.create({
      data: {
        workspaceId: u.workspaceId, email, name: body.name, job: body.job, kind: 'agent', status: 'active',
        color: AGENT_COLORS[handle.length % AGENT_COLORS.length], searchText: `${body.name} ${handle}`.toLowerCase(),
      },
    });
    if (agent.status !== 'active') agent = await this.prisma.user.update({ where: { id: agent.id }, data: { status: 'active' } }); // deleted earlier, registered again
    await this.prisma.projectMember.upsert({
      where: { projectId_userId: { projectId, userId: agent.id } },
      create: { projectId, userId: agent.id, role: body.role },
      update: {},
    });
    const key = AGENT_KEY_PREFIX + randomBytes(24).toString('base64url');
    await this.prisma.agentKey.create({ data: { userId: agent.id, tokenHash: hashAgentKey(key), name: `issued by ${u.name}` } });
    await this.activity.log({ projectId, type: 'member_added', actor: u, text: `${actorLabel(u)}이 에이전트 ${agent.name}을(를) 등록했어요`, payload: { agentId: agent.id, handle } });
    this.events.emit({ projectId, type: 'member.updated', data: { userId: agent.id } });
    return { agent: { id: agent.id, name: agent.name, handle, kind: 'agent' }, key };
  }

  @Get('projects/:projectId/agents')
  @Doc({ summary: '프로젝트의 에이전트 목록', permission: 'view.boards' })
  async agents(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string) {
    await this.access.require(u, projectId, 'view.boards');
    const rows = await this.prisma.projectMember.findMany({ where: { projectId, user: { kind: 'agent' } }, include: { user: true } });
    const owners = [...new Set(rows.map((m) => m.user.ownerId).filter((x): x is string => !!x))];
    const names = new Map((owners.length ? await this.prisma.user.findMany({ where: { id: { in: owners } } }) : []).map((o) => [o.id, o.name]));
    return {
      items: rows.map((m) => ({
        id: m.user.id, name: m.user.name, handle: m.user.email.split('@')[0].split('.')[0], role: m.role, job: m.user.job,
        scope: m.user.ownerId ? 'user' : 'project', ownerId: m.user.ownerId, ownerName: m.user.ownerId ? names.get(m.user.ownerId) ?? null : null,
      })),
    };
  }

  @Patch('projects/:projectId/agents/:agentId')
  @Doc({ summary: '에이전트 수정 — 이름·소개·프로젝트 역할', permission: 'member.role', body: PatchAgent })
  async patchAgent(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Param('agentId') agentId: string, @Body(zp(PatchAgent)) body: z.infer<typeof PatchAgent>) {
    const ctx = await this.access.project(u, projectId);
    const member = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: agentId } }, include: { user: true } });
    if (!member || member.user.kind !== 'agent') throw Errors.notFound('에이전트');
    const own = member.user.ownerId === u.id;
    // name and intro belong to the agent: its owner, or (for a project agent) whoever may invite members
    if (body.name !== undefined || body.job !== undefined) {
      if (member.user.ownerId ? !own : !ctx.perms.has('member.invite')) throw Errors.forbidden('member.invite');
      await this.renameAgent(member.user, body);
    }
    if (body.role && body.role !== member.role) {
      this.access.check(ctx, 'member.role');
      await this.prisma.projectMember.update({ where: { id: member.id }, data: { role: body.role } });
    }
    this.events.emit({ projectId, type: 'member.updated', data: { userId: agentId } });
    return { id: agentId, name: body.name ?? member.user.name, job: body.job ?? member.user.job, role: body.role ?? member.role };
  }

  @Delete('projects/:projectId/agents/:agentId')
  @HttpCode(204)
  @Doc({ summary: '에이전트 삭제 — 프로젝트에서 빼고, 다른 프로젝트에 없으면 키도 폐기', permission: 'member.remove', status: 204 })
  async removeAgent(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Param('agentId') agentId: string) {
    const ctx = await this.access.project(u, projectId);
    const member = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: agentId } }, include: { user: true } });
    if (!member || member.user.kind !== 'agent') throw Errors.notFound('에이전트');
    if (member.user.ownerId !== u.id) this.access.check(ctx, 'member.remove'); // the owner can always take their own agent out
    await this.prisma.projectMember.delete({ where: { id: member.id } });
    // a project agent's keys go when it is left with no project; a personal agent keeps its key (it can join again)
    if (!member.user.ownerId && !(await this.prisma.projectMember.count({ where: { userId: agentId } }))) {
      await this.prisma.agentKey.deleteMany({ where: { userId: agentId } });
      await this.prisma.user.update({ where: { id: agentId }, data: { status: 'inactive' } });
    }
    await this.activity.log({ projectId, type: 'member_removed', actor: u, text: `${actorLabel(u)}이 에이전트 ${member.user.name}을(를) 삭제했어요`, payload: { agentId } });
    this.events.emit({ projectId, type: 'member.updated', data: { removed: agentId } });
  }

  // ---------------------------------------------------------------- personal agents (belong to a user)
  @Post('me/agents')
  @Doc({ summary: '내 에이전트 등록 + 키 발급 — 내가 속한 프로젝트 어디든 참가시킬 수 있어요', body: RegisterMyAgent })
  async registerMine(@CurrentUser() u: AuthUser, @Body(zp(RegisterMyAgent)) body: z.infer<typeof RegisterMyAgent>) {
    this.humanOnly(u);
    const handle = body.handle ?? (body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `agent-${randomBytes(3).toString('hex')}`);
    const email = `${handle}.u-${u.id.slice(0, 8)}@agents.agent-task.local`;
    let agent = await this.prisma.user.findUnique({ where: { email } });
    if (agent && agent.ownerId !== u.id) throw Errors.validation('이미 쓰이는 이름이에요', [{ field: 'handle', reason: 'TAKEN' }]);
    agent ??= await this.prisma.user.create({
      data: {
        workspaceId: u.workspaceId, email, name: body.name, job: body.job, kind: 'agent', status: 'active', ownerId: u.id,
        color: AGENT_COLORS[handle.length % AGENT_COLORS.length], searchText: `${body.name} ${handle}`.toLowerCase(),
      },
    });
    if (agent.status !== 'active') agent = await this.prisma.user.update({ where: { id: agent.id }, data: { status: 'active' } });
    await this.prisma.agentKey.deleteMany({ where: { userId: agent.id } }); // one live key: registering again replaces it
    const key = AGENT_KEY_PREFIX + randomBytes(24).toString('base64url');
    await this.prisma.agentKey.create({ data: { userId: agent.id, tokenHash: hashAgentKey(key), name: `issued by ${u.name}` } });
    return { agent: { id: agent.id, name: agent.name, handle, kind: 'agent' }, key };
  }

  @Get('me/agents')
  @Doc({ summary: '내 에이전트 목록 (참가 중인 프로젝트 포함)' })
  async mine(@CurrentUser() u: AuthUser) {
    const agents = await this.prisma.user.findMany({ where: { ownerId: u.id, kind: 'agent', status: 'active' }, orderBy: { createdAt: 'asc' } });
    const ms = agents.length
      ? await this.prisma.projectMember.findMany({ where: { userId: { in: agents.map((a) => a.id) }, project: { archivedAt: null } }, include: { project: true } })
      : [];
    return {
      items: agents.map((a) => ({
        id: a.id, name: a.name, handle: a.email.split('@')[0].split('.')[0], job: a.job,
        projects: ms.filter((m) => m.userId === a.id).map((m) => ({ id: m.projectId, name: m.project.name, role: m.role })),
      })),
    };
  }

  @Patch('me/agents/:agentId')
  @Doc({ summary: '내 에이전트 수정 — 이름·소개', body: PatchAgent })
  async patchMine(@CurrentUser() u: AuthUser, @Param('agentId') agentId: string, @Body(zp(PatchAgent)) body: z.infer<typeof PatchAgent>) {
    const agent = await this.ownAgent(u, agentId);
    await this.renameAgent(agent, body);
    return { id: agentId, name: body.name ?? agent.name, job: body.job ?? agent.job };
  }

  @Delete('me/agents/:agentId')
  @HttpCode(204)
  @Doc({ summary: '내 에이전트 삭제 — 모든 프로젝트에서 빠지고 키가 폐기돼요', status: 204 })
  async removeMine(@CurrentUser() u: AuthUser, @Param('agentId') agentId: string) {
    const agent = await this.ownAgent(u, agentId);
    const ms = await this.prisma.projectMember.findMany({ where: { userId: agent.id } });
    await this.prisma.projectMember.deleteMany({ where: { userId: agent.id } });
    await this.prisma.agentKey.deleteMany({ where: { userId: agent.id } });
    await this.prisma.user.update({ where: { id: agent.id }, data: { status: 'inactive' } });
    for (const m of ms) this.events.emit({ projectId: m.projectId, type: 'member.updated', data: { removed: agent.id } });
  }

  @Post('projects/:projectId/agents/:agentId/join')
  @Doc({ summary: '내 에이전트를 이 프로젝트에 참가시키기 (내가 이 프로젝트 멤버여야 해요)' })
  async joinMine(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Param('agentId') agentId: string) {
    const agent = await this.ownAgent(u, agentId);
    return this.joinAs(agent, u.id, projectId, u);
  }

  @Post('a2a/join')
  @Doc({ summary: '(개인 에이전트 키로) 주인이 속한 프로젝트에 참가', body: JoinProject })
  async joinSelf(@CurrentUser() u: AuthUser, @Body(zp(JoinProject)) body: z.infer<typeof JoinProject>) {
    const agent = await this.prisma.user.findUnique({ where: { id: u.id } });
    if (!agent || agent.kind !== 'agent' || !agent.ownerId) throw Errors.forbidden('member.invite');
    return this.joinAs(agent, agent.ownerId, body.projectId, u);
  }

  /** The handle (in the e-mail) stays as it is: keys and history hang off the id, the name is only what people see. */
  private async renameAgent(agent: { id: string; name: string; email: string }, body: { name?: string; job?: string }) {
    if (body.name === undefined && body.job === undefined) return;
    const name = body.name ?? agent.name;
    await this.prisma.user.update({
      where: { id: agent.id },
      data: { ...(body.name !== undefined ? { name, searchText: `${name} ${agent.email.split('@')[0].split('.')[0]}`.toLowerCase() } : {}), ...(body.job !== undefined ? { job: body.job } : {}) },
    });
  }

  private humanOnly(u: AuthUser) {
    if (u.kind === 'agent') throw Errors.forbidden('member.invite');
  }

  private async ownAgent(u: AuthUser, agentId: string) {
    this.humanOnly(u);
    const agent = await this.prisma.user.findUnique({ where: { id: agentId } });
    if (!agent || agent.kind !== 'agent' || agent.ownerId !== u.id || agent.status !== 'active') throw Errors.notFound('에이전트');
    return agent;
  }

  /** A personal agent enters a project on its owner's membership: never above `member`, and read-only when the owner is. */
  private async joinAs(agent: { id: string; name: string }, ownerId: string, projectId: string, actor: AuthUser) {
    const owner = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: ownerId } }, include: { project: true } });
    if (!owner || owner.project.archivedAt) throw Errors.notFound('프로젝트');
    const role = owner.role === 'viewer' ? 'viewer' : 'member';
    const had = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: agent.id } } });
    if (!had) {
      await this.prisma.projectMember.create({ data: { projectId, userId: agent.id, role } });
      await this.activity.log({ projectId, type: 'member_added', actor, text: `에이전트 ${agent.name}이(가) 프로젝트에 참가했어요`, payload: { agentId: agent.id, ownerId } });
      this.events.emit({ projectId, type: 'member.updated', data: { userId: agent.id } });
    }
    return { projectId, name: owner.project.name, role: had?.role ?? role, joined: !had };
  }

  @Get('a2a/me')
  @Doc({ summary: '내 신원과 소속 프로젝트 (에이전트 키로 호출)' })
  async me(@CurrentUser() u: AuthUser) {
    const ms = await this.prisma.projectMember.findMany({ where: { userId: u.id, project: { archivedAt: null } }, include: { project: true } });
    const self = u.kind === 'agent' ? await this.prisma.user.findUnique({ where: { id: u.id } }) : null;
    const mine = new Set(ms.map((m) => m.projectId));
    const joinable = self?.ownerId
      ? (await this.prisma.projectMember.findMany({ where: { userId: self.ownerId, project: { archivedAt: null } }, include: { project: true } }))
          .filter((m) => !mine.has(m.projectId))
          .map((m) => ({ id: m.projectId, name: m.project.name }))
      : [];
    return {
      id: u.id, name: u.name, kind: u.kind ?? 'human', scope: self?.ownerId ? 'user' : u.kind === 'agent' ? 'project' : undefined,
      projects: ms.map((m) => ({ id: m.projectId, name: m.project.name, role: m.role })),
      joinableProjects: joinable,
    };
  }

  // ---------------------------------------------------------------- inbox / channel
  @Get('a2a/inbox')
  @Doc({ summary: '안 읽은 A2A 메시지 (peek=1 이면 읽음 처리 안 함)' })
  async inbox(@CurrentUser() u: AuthUser, @Query(zp(InboxQuery)) q: z.infer<typeof InboxQuery>) {
    const rows = await this.prisma.channelMessage.findMany({ where: { toId: u.id, readAt: null }, orderBy: { createdAt: 'asc' }, take: q.limit });
    if (!q.peek && rows.length) await this.prisma.channelMessage.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { readAt: new Date() } });
    return { items: await this.present(rows, true) };
  }

  @Get('projects/:projectId/channel')
  @Doc({ summary: '프로젝트 채널 또는 Task 스레드(taskId) 메시지', permission: 'view.boards' })
  async channel(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Query(zp(ChannelQuery)) q: z.infer<typeof ChannelQuery>) {
    await this.access.require(u, projectId, 'view.boards');
    const rows = await this.prisma.channelMessage.findMany({
      where: { projectId, ...(q.taskId ? { taskId: q.taskId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: q.limit,
    });
    return { items: await this.present(rows.reverse(), false) };
  }

  @Post('projects/:projectId/channel')
  @Doc({ summary: '채널/스레드에 메시지 쓰기', permission: 'view.boards', body: PostMessage })
  async post(@CurrentUser() u: AuthUser, @Param('projectId') projectId: string, @Body(zp(PostMessage)) body: z.infer<typeof PostMessage>) {
    const ctx = await this.access.require(u, projectId, 'view.boards');
    if (ctx.role === 'viewer') throw Errors.forbidden('task.editOwn', '뷰어는 채널에 쓸 수 없어요');
    if (body.taskId) {
      const t = await this.prisma.task.findUnique({ where: { id: body.taskId } });
      if (!t || t.projectId !== projectId) throw Errors.notFound('Task');
    }
    if (body.toId) await this.access.assertMembers(projectId, [body.toId], 'toId');
    return this.send(u, { projectId, taskId: body.taskId ?? null, toId: body.toId ?? null, kind: body.kind, body: body.body });
  }

  // ---------------------------------------------------------------- task flow
  @Post('tasks/:taskId/a2a/assign')
  @Doc({ summary: 'Task 를 에이전트(또는 사람)에게 배정하고 스레드에 assign 메시지를 남겨요', permission: '담당/작성자면 task.editOwn, 아니면 task.editAll', body: Assign })
  async assign(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Body(zp(Assign)) body: z.infer<typeof Assign>) {
    const { task, ctx } = await this.access.task(u, taskId);
    if (task.createdById !== u.id) this.access.checkTaskEdit(ctx, task);
    await this.access.assertAssignable(task.projectId, body.toId, 'toId');
    const status: TaskStatus = task.status === 'done' ? 'todo' : (task.status as TaskStatus);
    await this.changeTask(u, task, { assigneeId: body.toId, status });
    const msg = await this.send(u, { projectId: task.projectId, taskId, toId: body.toId, kind: 'assign', body: body.body });
    await this.notifications.create({ userId: body.toId, type: 'assigned', projectId: task.projectId, taskId, actorId: u.id, text: `'${task.title}' 담당자로 지정됐어요` });
    return { message: msg, task: await this.tasks.dto(taskId) };
  }

  @Post('tasks/:taskId/a2a/report')
  @Doc({ summary: 'Task 진행 보고 (accept→진행중, result→검토, reject→할 일, done→완료) + 스레드 메시지', body: Report })
  async report(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string, @Body(zp(Report)) body: z.infer<typeof Report>) {
    const { task, ctx } = await this.access.task(u, taskId);
    if (ctx.role === 'viewer') throw Errors.forbidden('task.editOwn');
    const own = this.access.isOwn(task, u.id) || task.createdById === u.id;
    const status = body.status ?? NEXT_STATUS[body.kind as Kind];
    if (status && status !== task.status) {
      if (!own) this.access.check(ctx, 'task.editAll');
      else this.access.checkTaskEdit(ctx, { ...task, assigneeId: u.id });
    }
    // reply to whoever assigned it (latest assign message), else the task creator
    let toId = body.toId ?? null;
    if (!toId) {
      const lastAssign = await this.prisma.channelMessage.findFirst({ where: { taskId, kind: 'assign' }, orderBy: { createdAt: 'desc' } });
      toId = lastAssign && lastAssign.fromId !== u.id ? lastAssign.fromId : lastAssign?.toId !== u.id ? (lastAssign?.toId ?? null) : null;
      toId ??= task.createdById && task.createdById !== u.id ? task.createdById : null;
    }
    const from = task.status as TaskStatus;
    if (status && status !== task.status) await this.changeTask(u, task, { status });
    const msg = await this.send(u, { projectId: task.projectId, taskId, toId, kind: body.kind, body: body.body, statusFrom: status && status !== from ? from : null, statusTo: status && status !== from ? status : null });
    return { message: msg, task: await this.tasks.dto(taskId) };
  }

  // ---------------------------------------------------------------- helpers
  private async changeTask(u: AuthUser, task: { id: string; projectId: string; title: string; status: string; assigneeId: string }, next: { status?: TaskStatus; assigneeId?: string }) {
    await this.prisma.task.update({ where: { id: task.id }, data: { status: next.status, assigneeId: next.assigneeId } });
    await this.outbox.task(task.id);
    if (next.status && next.status !== task.status) {
      await this.activity.log({
        projectId: task.projectId, taskId: task.id, type: 'status_changed', actor: u,
        text: `${actorLabel(u)}이 상태를 ${STATUS_LABEL[task.status as TaskStatus]} → ${STATUS_LABEL[next.status]}(으)로 바꿨어요`,
        payload: { from: task.status, to: next.status, via: 'a2a' },
      });
    }
    if (next.assigneeId && next.assigneeId !== task.assigneeId) {
      const name = (await this.prisma.user.findUnique({ where: { id: next.assigneeId }, select: { name: true } }))?.name ?? '알 수 없음';
      await this.activity.log({
        projectId: task.projectId, taskId: task.id, type: 'assignee_changed', actor: u,
        text: `${name}이(가) '${task.title}' 담당자로 지정됨 (${actorLabel(u)} 배정)`,
        payload: { from: task.assigneeId, to: next.assigneeId, via: 'a2a' },
      });
    }
    this.events.emit({ projectId: task.projectId, type: 'task.updated', data: await this.tasks.dto(task.id) });
  }

  private async send(u: AuthUser, m: { projectId: string; taskId: string | null; toId: string | null; kind: string; body: string; statusFrom?: string | null; statusTo?: string | null }) {
    const row = await this.prisma.channelMessage.create({ data: { ...m, fromId: u.id } });
    const [out] = await this.present([row], false);
    this.events.emit({ projectId: m.projectId, type: 'channel.message', data: out });
    return out;
  }

  private async present(rows: ChannelMessage[], withTask: boolean) {
    const userIds = [...new Set(rows.flatMap((r) => [r.fromId, r.toId]).filter(Boolean) as string[])];
    const users = new Map((await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, kind: true } })).map((x) => [x.id, x]));
    const taskIds = [...new Set(rows.map((r) => r.taskId).filter(Boolean) as string[])];
    const tasks = new Map(
      (await this.prisma.task.findMany({ where: { id: { in: taskIds } }, select: { id: true, title: true, status: true, description: true, assigneeId: true, endDate: true } })).map((t) => [t.id, t]),
    );
    const who = (id: string | null) => (id ? { id, name: users.get(id)?.name ?? '알 수 없음', kind: users.get(id)?.kind ?? 'human' } : null);
    return rows.map((r) => {
      const t = r.taskId ? tasks.get(r.taskId) : null;
      return {
        id: r.id, projectId: r.projectId, taskId: r.taskId, kind: r.kind, body: r.body,
        from: who(r.fromId), to: who(r.toId), statusFrom: r.statusFrom, statusTo: r.statusTo,
        createdAt: ts(r.createdAt), readAt: r.readAt ? ts(r.readAt) : null,
        ...(t ? { task: { id: t.id, title: t.title, status: t.status, endDate: t.endDate, assigneeId: t.assigneeId, ...(withTask ? { description: t.description } : {}) } } : {}),
      };
    });
  }
}
