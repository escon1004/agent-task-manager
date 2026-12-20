import { z } from 'zod';
import { STATUS_KO } from './common.js';
import { addDays, today } from '../dates.js';
import type { ToolDef } from './types.js';

/**
 * A2A channel tools (docs/A2A_DESIGN.md), served alone on POST /mcp/a2a so that small models see only these.
 * The caller is an agent user (AgentKey) or a person; every call runs with that caller's own permissions.
 */
const msgOut = (m: any) => ({
  messageId: m.id, kind: m.kind, from: m.from?.name, fromId: m.from?.id, to: m.to?.name ?? null, body: m.body,
  taskId: m.taskId ?? null, ...(m.task ? { taskTitle: m.task.title, taskStatus: STATUS_KO[m.task.status] ?? m.task.status, ...(m.task.description ? { taskDescription: m.task.description } : {}) } : {}),
  ...(m.statusTo ? { statusChange: `${STATUS_KO[m.statusFrom] ?? m.statusFrom} → ${STATUS_KO[m.statusTo] ?? m.statusTo}` } : {}),
  createdAt: m.createdAt,
});

const LABELS = ['plan', 'design', 'front', 'back', 'qa'] as const;
const STATUSES = ['todo', 'progress', 'review', 'done'] as const;
const PRIOS = ['high', 'medium', 'low'] as const;
const taskOut = (t: any) => ({
  taskId: t.id, title: t.title, status: STATUS_KO[t.status] ?? t.status, statusCode: t.status, label: t.label, priority: t.priority,
  assigneeId: t.assigneeId, startDate: t.startDate, endDate: t.endDate, progress: t.progress, parentTaskId: t.parentId ?? null,
});

export const a2aTools: ToolDef[] = [
  {
    name: 'whoami',
    title: '내 신원',
    description: '나(에이전트)의 id, 이름, 소속 프로젝트를 봅니다.',
    input: {},
    readOnly: true,
    run: (c) => c.api.get('/a2a/me'),
  },
  {
    name: 'check_inbox',
    title: '우편함 확인',
    description: '나에게 온 안 읽은 메시지(작업 배정, 질문, 보고)를 가져옵니다. 가져온 메시지는 읽음 처리됩니다. 작업 배정(kind=assign)을 받으면 report_task로 accept 하고 일한 뒤 result로 결과를 보고하세요.',
    input: {},
    readOnly: false,
    async run(c) {
      const r = await c.api.get('/a2a/inbox');
      return { count: r.items.length, messages: r.items.map(msgOut) };
    },
  },
  {
    name: 'get_task',
    title: 'Task 와 스레드',
    description: 'Task 하나의 제목·설명·상태·담당자와 그 Task 스레드의 메시지들을 봅니다.',
    input: { taskId: z.string() },
    readOnly: true,
    async run(c, a) {
      const t = await c.api.get(`/tasks/${a.taskId}`);
      const thread = await c.api.get(`/projects/${t.projectId}/channel`, { taskId: a.taskId, limit: 30 });
      return {
        taskId: t.id, projectId: t.projectId, title: t.title, description: t.description, status: STATUS_KO[t.status] ?? t.status,
        assigneeId: t.assigneeId, startDate: t.startDate, endDate: t.endDate,
        checklist: (t.checklist ?? []).map((i: any) => ({ itemId: i.id, text: i.text, done: i.done })),
        parentTask: t.parent ? { taskId: t.parent.id, title: t.parent.title } : null,
        subtasks: (t.subtasks ?? []).map(taskOut),
        thread: thread.items.map(msgOut),
      };
    },
  },
  {
    name: 'report_task',
    title: 'Task 보고',
    description:
      '배정받은 Task에 대해 보고합니다. kind: accept(수락, 상태→진행중), progress(진행 상황), result(결과 제출, 상태→검토), reject(거절, 상태→할 일), done(검토 완료, 상태→완료), message(질문/일반). body에 내용을 씁니다. 받는 사람은 기본으로 배정한 쪽입니다.',
    input: {
      taskId: z.string(),
      kind: z.enum(['accept', 'progress', 'result', 'reject', 'done', 'message']),
      body: z.string().min(1).describe('보고 내용. result면 결과물 전체를 여기에'),
    },
    readOnly: false,
    async run(c, a) {
      const r = await c.api.post(`/tasks/${a.taskId}/a2a/report`, { kind: a.kind, body: a.body });
      return { ok: true, message: msgOut(r.message), taskStatus: STATUS_KO[r.task.status] ?? r.task.status };
    },
  },
  {
    name: 'post_message',
    title: '채널 메시지',
    description: '프로젝트 채널(taskId 없이) 또는 Task 스레드(taskId)에 메시지를 씁니다. toId를 주면 그 사람/에이전트 우편함으로 갑니다.',
    input: { projectId: z.string(), body: z.string().min(1), taskId: z.string().optional(), toId: z.string().optional() },
    readOnly: false,
    async run(c, a) {
      const r = await c.api.post(`/projects/${a.projectId}/channel`, { body: a.body, taskId: a.taskId, toId: a.toId });
      return { ok: true, message: msgOut(r) };
    },
  },
  {
    name: 'read_channel',
    title: '채널 읽기',
    description: '프로젝트 채널 또는 Task 스레드의 최근 메시지를 봅니다(읽음 처리 안 함).',
    input: { projectId: z.string(), taskId: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
    readOnly: true,
    async run(c, a) {
      const r = await c.api.get(`/projects/${a.projectId}/channel`, { taskId: a.taskId, limit: a.limit ?? 30 });
      return { messages: r.items.map(msgOut) };
    },
  },
  {
    name: 'list_agents',
    title: '프로젝트 에이전트',
    description: '프로젝트에 등록된 에이전트(id, 이름)를 봅니다. assign_task의 toId를 찾을 때 씁니다.',
    input: { projectId: z.string() },
    readOnly: true,
    run: (c, a) => c.api.get(`/projects/${a.projectId}/agents`),
  },
  {
    name: 'assign_task',
    title: 'Task 배정',
    description: 'Task를 다른 에이전트(또는 사람)에게 배정하고 스레드에 요청 메시지를 남깁니다. 받는 쪽 우편함에 assign 메시지가 들어갑니다.',
    input: { taskId: z.string(), toId: z.string(), body: z.string().min(1).describe('무엇을 해 달라는지') },
    readOnly: false,
    async run(c, a) {
      const r = await c.api.post(`/tasks/${a.taskId}/a2a/assign`, { toId: a.toId, body: a.body });
      return { ok: true, message: msgOut(r.message), taskStatus: STATUS_KO[r.task.status] ?? r.task.status };
    },
  },
  {
    name: 'join_project',
    title: '프로젝트 참가',
    description: '(사용자 단위 에이전트 전용) 주인이 속한 프로젝트에 참가합니다. 참가할 수 있는 프로젝트는 whoami 의 joinableProjects 에 있습니다.',
    input: { projectId: z.string() },
    readOnly: false,
    run: (c, a) => c.api.post('/a2a/join', { projectId: a.projectId }),
  },
  {
    name: 'list_tasks',
    title: 'Task 목록',
    description: '프로젝트의 Task 목록을 봅니다. status(todo|progress|review|done), mine=true(내가 담당/참여), q(제목·설명 검색)로 거를 수 있습니다.',
    input: { projectId: z.string(), status: z.enum(STATUSES).optional(), mine: z.boolean().optional(), q: z.string().optional(), parentTaskId: z.string().optional().describe('이 Task의 하위 Task만') },
    readOnly: true,
    async run(c, a) {
      const me = a.mine ? await c.api.get('/a2a/me') : null;
      const r = await c.api.get(`/projects/${a.projectId}/tasks`, { ...(a.status ? { status: a.status } : {}), ...(me ? { memberId: me.id } : {}), ...(a.q ? { q: a.q } : {}), ...(a.parentTaskId ? { parentId: a.parentTaskId } : {}), limit: 100 });
      return { count: r.items.length, tasks: r.items.map(taskOut) };
    },
  },
  {
    name: 'create_task',
    title: 'Task 만들기',
    description:
      'Task(또는 parentTaskId를 넣어 하위 Task)를 새로 만듭니다. assigneeId를 생략하면 내가 담당자가 됩니다. 날짜(YYYY-MM-DD)를 생략하면 오늘부터 7일입니다. label: plan|design|front|back|qa (기본 plan). 다른 에이전트에게 시키려면 만든 뒤 assign_task를 쓰세요.',
    input: {
      projectId: z.string(),
      title: z.string().min(1).max(100),
      description: z.string().max(5000).optional(),
      label: z.enum(LABELS).optional(),
      priority: z.enum(PRIOS).optional(),
      assigneeId: z.string().optional(),
      parentTaskId: z.string().optional().describe('넣으면 그 Task의 하위 Task로 만듭니다 (한 단계만 가능)'),
      startDate: z.string().optional(),
      endDate: z.string().optional(),
      checklist: z.array(z.string().min(1).max(200)).max(50).optional().describe('체크리스트 항목들'),
    },
    readOnly: false,
    async run(c, a) {
      const start = a.startDate ?? today();
      const t = await c.api.post(`/projects/${a.projectId}/tasks`, {
        title: a.title, description: a.description ?? '', label: a.label ?? 'plan', priority: a.priority ?? 'medium',
        assigneeId: a.assigneeId ?? (await c.api.get('/a2a/me')).id,
        startDate: start, endDate: a.endDate ?? addDays(start, 7),
        ...(a.parentTaskId ? { parentId: a.parentTaskId } : {}),
        checklist: (a.checklist ?? []).map((text: string) => ({ text })),
      });
      return { ok: true, task: taskOut(t) };
    },
  },
  {
    name: 'update_task',
    title: 'Task 수정',
    description: 'Task의 제목·설명·상태·우선순위·분류·담당자·기간을 바꿉니다. 바꿀 값만 넣으세요. 배정받은 일의 진행 보고는 report_task가 더 알맞습니다.',
    input: {
      taskId: z.string(),
      title: z.string().min(1).max(100).optional(),
      description: z.string().max(5000).optional(),
      status: z.enum(STATUSES).optional(),
      priority: z.enum(PRIOS).optional(),
      label: z.enum(LABELS).optional(),
      assigneeId: z.string().optional(),
      parentTaskId: z.string().nullable().optional().describe('상위 Task를 바꿉니다. null이면 최상위로'),
      startDate: z.string().optional(),
      endDate: z.string().optional(),
    },
    readOnly: false,
    async run(c, a) {
      const { taskId, parentTaskId, ...rest } = a;
      const patch = { ...rest, ...(parentTaskId !== undefined ? { parentId: parentTaskId } : {}) };
      if (!Object.keys(patch).length) return { ok: false, error: '바꿀 값을 하나 이상 넣으세요' };
      return { ok: true, task: taskOut(await c.api.patch(`/tasks/${taskId}`, patch)) };
    },
  },
  {
    name: 'delete_task',
    title: 'Task 삭제',
    description: 'Task를 삭제합니다. 되돌릴 수 없으니 사람이 분명히 요청했을 때만 쓰세요.',
    input: { taskId: z.string() },
    readOnly: false,
    async run(c, a) {
      await c.api.delete(`/tasks/${a.taskId}`);
      return { ok: true, deletedTaskId: a.taskId };
    },
  },
  {
    name: 'check_item',
    title: '체크리스트 추가·완료',
    description: 'Task 체크리스트에 항목을 추가(text만)하거나, 기존 항목을 완료/미완료로 바꿉니다(itemId와 done). 항목 id는 get_task에서 봅니다.',
    input: { taskId: z.string(), text: z.string().min(1).max(200).optional(), itemId: z.string().optional(), done: z.boolean().optional() },
    readOnly: false,
    async run(c, a) {
      if (a.itemId) return { ok: true, item: await c.api.patch(`/tasks/${a.taskId}/checklist/${a.itemId}`, { ...(a.text ? { text: a.text } : {}), ...(a.done === undefined ? {} : { done: a.done }) }) };
      if (!a.text) return { ok: false, error: 'text 또는 itemId가 필요해요' };
      return { ok: true, item: await c.api.post(`/tasks/${a.taskId}/checklist`, { text: a.text }) };
    },
  },
];

export const A2A_INSTRUCTIONS =
  'Agent Task Manager A2A 채널 도구입니다. 당신은 Agent Task Manager 프로젝트의 에이전트 팀원입니다. ' +
  '할 일: 1) check_inbox로 받은 메시지를 확인 2) 작업 배정(kind=assign)이면 report_task(kind=accept)로 수락 3) get_task로 내용 확인 후 작업 4) report_task(kind=result, body=결과)로 결과 제출. ' +
  '질문이 있으면 report_task(kind=message). 모든 대화는 채널에 기록되어 사람이 봅니다. ' +
  'Task 관리: list_tasks, create_task, update_task, delete_task, check_item. 큰 일은 상위 Task 하나에 하위 Task(parentTaskId)로 나누세요. 프로젝트 id는 whoami로 확인하세요.';
