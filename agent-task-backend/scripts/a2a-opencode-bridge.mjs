// Wakes OpenCode (one continued session per agent) when an A2A message arrives for an agent (docs/A2A_DESIGN.md "깨우기").
// Listens to the project SSE stream with the agent's key; on channel.message addressed to the agent it runs
//   opencode run -s <session> -m <model> --auto "<check your inbox>"
// in OPENCODE_DIR (whose opencode.json points at agent-task-mcp /mcp/a2a). One run at a time; messages that arrive
// during a run trigger one more run afterwards.
//
//   OPENCODE_BIN=... OPENCODE_SESSION=ses_... OPENCODE_DIR=D:\path OPENCODE_MODEL=dgx/Mistral-5-Nano \
//   node scripts/a2a-opencode-bridge.mjs mistral [logfile.jsonl]
// Without OPENCODE_AUTO=1 OpenCode asks for tool permissions as usual (approve them in the OpenCode app).
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const [handle = 'mistral', logFile] = process.argv.slice(2);
// Where the agent lives:
//  - BRIDGE_REMOTE=1: the server and key OpenCode itself uses (mcp server "agent-task" in the global OpenCode config).
//    The key is read from that file at run time and is never logged. Every project the agent is in is watched.
//  - otherwise: the local test server described by .data/a2a-keys.json.
const remote = process.env.BRIDGE_REMOTE === '1';
let keys, me;
if (remote) {
  const cfgFile = process.env.OPENCODE_CONFIG ?? resolve(homedir(), '.config', 'opencode', 'opencode.json');
  const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
  const srv = cfg.mcp?.servers?.['agent-task'] ?? cfg.mcp?.['agent-task'];
  // OpenCode lets a config value point elsewhere: {file:path} (~ and relative-to-config allowed) or {env:NAME}
  const cfgDir = dirname(cfgFile);
  const expand = (v) =>
    String(v ?? '')
      .replace(/\{env:([^}]+)\}/g, (_, n) => process.env[n] ?? '')
      .replace(/\{file:([^}]+)\}/g, (_, f) => readFileSync(f.startsWith('~') ? resolve(homedir(), f.slice(2)) : resolve(cfgDir, f), 'utf8').trim());
  const key = /^Bearer\s+(\S+)/i.exec(expand(srv?.headers?.Authorization ?? srv?.headers?.authorization))?.[1];
  if (!srv?.url || !key) throw new Error('no mcp server "agent-task" with an Authorization header in the OpenCode config');
  keys = { backendUrl: new URL(srv.url).origin + '/api/v1' };
  me = { key };
} else {
  keys = JSON.parse(readFileSync(process.env.A2A_KEYS ?? resolve(root, '.data', 'a2a-keys.json'), 'utf8'));
  me = keys.agents[handle];
  if (!me) throw new Error(`no agent ${handle} in a2a-keys.json`);
}
const bin = process.env.OPENCODE_BIN ?? 'opencode';
// One OpenCode session per agent, continued on every wake (its id is kept in .data/bridge-<handle>.session).
// OPENCODE_SESSION pins a session; BRIDGE_FRESH=1 goes back to a new session per wake.
// `opencode run` cannot issue /compact (it is sent as plain text), so a long session relies on OpenCode's own auto-compaction.
const sessionFile = resolve(root, '.data', `bridge-${handle}.session`);
const fresh = process.env.BRIDGE_FRESH === '1';
let session = process.env.OPENCODE_SESSION ?? (!fresh && existsSync(sessionFile) ? readFileSync(sessionFile, 'utf8').trim() || undefined : undefined);
const model = process.env.OPENCODE_MODEL ?? 'dgx/Mistral-5-Nano';
const dir = process.env.OPENCODE_DIR ?? process.cwd();
const PROMPT =
  process.env.BRIDGE_PROMPT ??
  'A2A 우편함에 새 메시지가 왔어. agent-task 도구로 처리해: 1) check_inbox 2) 작업 배정(assign)이면 report_task(kind=accept) 3) get_task로 내용 확인 후 요청한 작업 수행 4) report_task(kind=result, body=결과 전문). ' +
  '질문(message)이면 답을 report_task(kind=message)로. 검토 피드백이면 반영해서 다시 result. ' +
  '서브에이전트(task 도구)는 절대 쓰지 말고 모든 일을 직접 처리해 (로컬 모델이라 병렬 호출이 느려짐). ' +
  (process.env.BRIDGE_GIT_RULE ??
    '작업 설명이 커밋을 금지하지 않으면, 검증이 끝난 뒤 바꾼 파일만 경로 지정으로 커밋하고 지금 브랜치를 origin에 푸시해: ' +
      'git add -- <파일들> && git commit --author="Mistral 5 Nano <mistral-5-nano@users.noreply.local>" -m "<요약>" -m "Written by Mistral 5 Nano via the Agent Task Manager A2A channel." -- <파일들> && git push -u origin HEAD. ' +
      '강제 푸시(--force) 금지, 다른 브랜치로 바꾸지 말 것, opencode.json·.env 같은 설정·비밀 파일은 커밋하지 말 것. result 보고에 커밋 해시와 푸시 결과를 넣어. ') +
  '일하는 동안 Task를 최신으로 유지해: 체크리스트 항목을 끝낼 때마다 check_item(itemId, done=true)으로 체크하고(항목 id는 get_task), 큰 단계가 끝나면 report_task(kind=progress)로 한 줄 남겨. 일이 여러 덩어리면 create_task(parentTaskId=그 Task)로 하위 Task를 만들어 나눠도 돼. ' +
  '끝나면 한 줄로 무엇을 했는지 말해.';

const log = (event, data = {}) => {
  const line = JSON.stringify({ t: new Date().toISOString(), event, ...data });
  console.log(line);
  if (logFile) appendFileSync(logFile, line + '\n');
};

let running = false;
let pending = false;
async function wake(reason) {
  if (running) return void (pending = true);
  running = true;
  try {
    do {
      pending = false;
      log('wake', { reason, session });
      const args = ['run', ...(session ? ['-s', session] : ['--title', fresh ? `Agent Task Manager A2A: ${reason}`.slice(0, 80) : `Agent Task Manager A2A (${handle})`]), '-m', model, '--format', 'json', ...(process.env.OPENCODE_AUTO === '1' ? ['--auto'] : []), PROMPT];
      const out = await new Promise((res) => {
        const p = spawn(bin, args, { cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); // stdin closed: opencode run reads it otherwise
        let buf = '';
        p.stdout.on('data', (d) => (buf += d));
        p.stderr.on('data', (d) => (buf += d));
        p.on('close', (code) => res({ code, buf }));
      });
      const tools = [];
      let text = '';
      for (const l of out.buf.split(/\r?\n/)) {
        try {
          const e = JSON.parse(l);
          if (!fresh && !session && e.sessionID) {
            session = e.sessionID; // first wake made the session: every later wake continues it
            writeFileSync(sessionFile, session);
            log('session', { session });
          }
          if (e.type === 'tool_use') tools.push(...(e.part?.state?.metadata?.metadata?.toolCalls?.map((x) => x.tool) ?? [e.part?.tool]));
          if (e.type === 'text') text = e.part?.text ?? text;
        } catch {}
      }
      log('run_done', { code: out.code, tools, text: text.slice(0, 2000) });
    } while (pending);
  } finally {
    running = false;
  }
}

async function listen(projectId) {
  const url = `${keys.backendUrl}/projects/${projectId}/events?access_token=${encodeURIComponent(me.key)}`;
  for (;;) {
    try {
      const res = await fetch(url, { headers: { Accept: 'text/event-stream' } });
      if (!res.ok) throw new Error(`SSE ${res.status}`);
      log('sse_open', { agent: handle, projectId });
      const dec = new TextDecoder();
      let buf = '';
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const type = /^event: ?(.*)$/m.exec(block)?.[1];
          const data = /^data: ?(.*)$/m.exec(block)?.[1];
          if (type !== 'channel.message' || !data) continue;
          const m = JSON.parse(data);
          if (m.to?.id !== me.id || m.from?.id === me.id) continue;
          log('inbox', { from: m.from?.name, kind: m.kind, taskId: m.taskId, body: m.body.slice(0, 300) });
          void wake(`${m.kind} from ${m.from?.name}`);
        }
      }
    } catch (e) {
      log('sse_error', { message: String(e?.message ?? e) });
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

const auth = { Authorization: `Bearer ${me.key}` };
const peek = (why) =>
  fetch(`${keys.backendUrl}/a2a/inbox?peek=1`, { headers: auth })
    .then((r) => r.json())
    .then((j) => j.items?.length && wake(`${j.items.length} waiting${why}`))
    .catch(() => {});

if (remote) {
  // watch every project the agent is in, and keep looking for new ones (a personal agent can be added to more)
  const watched = new Set();
  const sync = async () => {
    try {
      const res = await fetch(`${keys.backendUrl}/a2a/me`, { headers: auth, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return log('sync_error', { message: `a2a/me answered ${res.status}: is the key in the OpenCode config still valid?` });
      const who = await res.json();
      if (!me.id) log('whoami', { agent: who.name, projects: (who.projects ?? []).map((p) => p.name) });
      me.id ??= who.id;
      for (const p of who.projects ?? []) {
        if (watched.has(p.id)) continue;
        watched.add(p.id);
        void listen(p.id);
      }
    } catch (e) {
      log('sync_error', { message: String(e?.message ?? e) });
    }
  };
  await sync();
  setInterval(sync, 5 * 60_000);
  setInterval(() => peek(' (poll)'), 60_000); // safety net for a dropped event stream
} else void listen(keys.projectId);
// pick up anything already waiting
peek('');
