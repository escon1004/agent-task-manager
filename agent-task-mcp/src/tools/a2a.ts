import { z } from 'zod';
import { STATUS_KO } from './common.js';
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
        checklist: (t.checklist ?? []).map((i: any) => ({ text: i.text, done: i.done })),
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
];

export const A2A_INSTRUCTIONS =
  'Agent Task Manager A2A 채널 도구입니다. 당신은 Agent Task Manager 프로젝트의 에이전트 팀원입니다. ' +
  '할 일: 1) check_inbox로 받은 메시지를 확인 2) 작업 배정(kind=assign)이면 report_task(kind=accept)로 수락 3) get_task로 내용 확인 후 작업 4) report_task(kind=result, body=결과)로 결과 제출. ' +
  '질문이 있으면 report_task(kind=message). 모든 대화는 채널에 기록되어 사람이 봅니다.';
