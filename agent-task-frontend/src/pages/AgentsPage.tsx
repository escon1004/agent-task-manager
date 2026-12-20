import { useCallback, useEffect, useState } from 'react';
import { request } from '../api/http';
import { Button, PageTitle, TextField } from '../components/ui';
import { useApp } from '../store/AppContext';
import './pages.css';

interface AgentRow {
  id: string;
  name: string;
  handle: string;
  role: string;
  job: string;
  scope: 'user' | 'project';
  ownerId: string | null;
  ownerName: string | null;
}
interface MyAgent {
  id: string;
  name: string;
  handle: string;
  job: string;
  projects: { id: string; name: string; role: string }[];
}

const MCP_URL = `${window.location.origin}/mcp`;
const ROLE_KO: Record<string, string> = { admin: '관리자', manager: '매니저', member: '팀원', viewer: '뷰어' };
const cell = { padding: '8px 8px 8px 0' } as const;
const th = { fontWeight: 500, padding: '6px 8px 6px 0' } as const;
const inline = { border: '1px solid var(--border)', borderRadius: 6, padding: '5px 8px', font: 'inherit', width: '100%', minWidth: 0 } as const;

/**
 * Two kinds of agents:
 *  - a project agent belongs to one project (registered here by whoever may invite members);
 *  - a personal agent belongs to a user and can join any project that user is a member of.
 */
export function AgentsPage() {
  const { project, me, refreshMembers } = useApp();
  const pid = project?.id;
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [mine, setMine] = useState<MyAgent[]>([]);
  const [form, setForm] = useState({ pName: '', pRole: 'member' as 'member' | 'manager', mName: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [issued, setIssued] = useState<{ name: string; key: string; personal: boolean } | null>(null);
  const [copied, setCopied] = useState('');
  const [edit, setEdit] = useState<{ id: string; personal: boolean; name: string; job: string; role: string } | null>(null);

  const load = useCallback(() => {
    request<{ items: MyAgent[] }>('/me/agents')
      .then((r) => setMine(r.items))
      .catch(() => undefined);
    if (pid)
      request<{ items: AgentRow[] }>(`/projects/${pid}/agents`)
        .then((r) => setAgents(r.items))
        .catch(() => undefined);
  }, [pid]);
  useEffect(() => {
    setIssued(null);
    setEdit(null);
    load();
  }, [load]);

  if (!project) return null;

  /** runs one change, shows its error, and reloads both lists */
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      load();
      refreshMembers(); // agents are members: the team screens must see the change too
      return true;
    } catch (err) {
      setError((err as Error).message || '처리하지 못했어요');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const register = (personal: boolean) => async (e: React.FormEvent) => {
    e.preventDefault();
    const name = (personal ? form.mName : form.pName).trim();
    if (!name) return setError('에이전트 이름을 입력하세요');
    await run(async () => {
      const r = personal
        ? await request<{ agent: { name: string }; key: string }>('/me/agents', { method: 'POST', body: { name }, quiet: true })
        : await request<{ agent: { name: string }; key: string }>(`/projects/${pid}/agents`, { method: 'POST', body: { name, role: form.pRole }, quiet: true });
      setIssued({ name: r.agent.name, key: r.key, personal });
      setForm((f) => (personal ? { ...f, mName: '' } : { ...f, pName: '' }));
    });
  };

  const saveEdit = async () => {
    if (!edit) return;
    if (!edit.name.trim()) return setError('이름을 입력하세요');
    const ok = await run(() =>
      edit.personal
        ? request(`/me/agents/${edit.id}`, { method: 'PATCH', body: { name: edit.name.trim(), job: edit.job.trim() }, quiet: true })
        : request(`/projects/${pid}/agents/${edit.id}`, {
            method: 'PATCH',
            body: { name: edit.name.trim(), job: edit.job.trim(), ...(edit.role !== 'admin' ? { role: edit.role } : {}) },
            quiet: true,
          }),
    );
    if (ok) setEdit(null);
  };

  const removeFromProject = (a: { id: string; name: string }, personal: boolean) => {
    const msg = personal ? `${a.name}을(를) 이 프로젝트에서 뺄까요?` : `${a.name} 에이전트를 삭제할까요? 이 에이전트의 키는 더 이상 쓸 수 없어요.`;
    if (window.confirm(msg)) run(() => request(`/projects/${pid}/agents/${a.id}`, { method: 'DELETE', quiet: true }));
  };
  const removeMine = (a: MyAgent) => {
    if (window.confirm(`${a.name} 에이전트를 삭제할까요? 참가한 모든 프로젝트에서 빠지고 키를 더 이상 쓸 수 없어요.`))
      run(() => request(`/me/agents/${a.id}`, { method: 'DELETE', quiet: true }));
  };
  const join = (a: MyAgent) => run(() => request(`/projects/${pid}/agents/${a.id}/join`, { method: 'POST', quiet: true }));

  const copy = (label: string, text: string) =>
    navigator.clipboard.writeText(text).then(() => {
      setCopied(label);
      window.setTimeout(() => setCopied(''), 1500);
    });

  const key = issued?.key ?? 'mak_…';
  const claudeCmd = `claude mcp add --transport http agent-task ${MCP_URL} --header "Authorization: Bearer ${key}"`;
  const opencode = JSON.stringify({ mcp: { 'agent-task': { type: 'remote', url: MCP_URL, headers: { Authorization: `Bearer ${key}` } } } }, null, 2);

  const issuedBox = (personal: boolean) =>
    issued && issued.personal === personal ? (
      <div style={{ marginTop: 16, padding: 14, borderRadius: 8, background: 'var(--primary-soft)' }}>
        <strong>{issued.name}의 키</strong>
        <span className="muted"> · 지금만 볼 수 있어요. 안전한 곳에 보관하세요.</span>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
          <code style={{ flex: 1, overflowWrap: 'anywhere', fontSize: 13 }}>{issued.key}</code>
          <Button variant="secondary" onClick={() => copy('key', issued.key)}>
            {copied === 'key' ? '복사됨' : '복사'}
          </Button>
        </div>
      </div>
    ) : null;

  const actions = (buttons: [string, () => void, boolean?][]) => (
    <td style={{ ...cell, textAlign: 'right', whiteSpace: 'nowrap' }}>
      {buttons.map(([label, onClick, danger]) => (
        <button key={label} type="button" className="link-btn" style={{ marginLeft: 12, ...(danger ? { color: 'var(--danger, #DC2626)' } : {}) }} disabled={busy} onClick={onClick}>
          {label}
        </button>
      ))}
    </td>
  );
  const editing = (id: string, personal: boolean) => !!edit && edit.id === id && edit.personal === personal;

  return (
    <div className="agents-page">
      <PageTitle title="에이전트" description={`${project.name} · 이 프로젝트의 에이전트 ${agents.length}명 · 내 에이전트 ${mine.length}명`} />
      {error && (
        <p role="alert" style={{ color: 'var(--danger, #DC2626)', margin: '0 0 12px' }}>
          {error}
        </p>
      )}

      {/* ---------------------------------------------------------- personal agents */}
      <section className="card panel">
        <h2 className="panel-title">내 에이전트</h2>
        <p className="muted" style={{ margin: '6px 0 14px' }}>
          나에게 붙는 에이전트예요. 키 하나로 내가 속한 프로젝트 어디든 참가시킬 수 있어요.
        </p>
        <form onSubmit={register(true)} style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <TextField label="이름" placeholder="예: 내 Claude" value={form.mName} onChange={(e) => setForm((f) => ({ ...f, mName: e.target.value }))} maxLength={40} />
          <Button type="submit" disabled={busy}>
            등록하고 키 받기
          </Button>
        </form>
        {issuedBox(true)}
        {mine.length > 0 && (
          <table style={{ width: '100%', marginTop: 14, borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ textAlign: 'left' }} className="muted">
                <th style={th}>이름</th>
                <th style={th}>소개</th>
                <th style={th}>참가 중인 프로젝트</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {mine.map((a) => {
                const here = a.projects.some((p) => p.id === pid);
                return editing(a.id, true) ? (
                  <tr key={a.id} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={cell}>
                      <input style={inline} value={edit!.name} maxLength={40} onChange={(e) => setEdit({ ...edit!, name: e.target.value })} aria-label="이름" />
                    </td>
                    <td style={cell}>
                      <input style={inline} value={edit!.job} maxLength={40} onChange={(e) => setEdit({ ...edit!, job: e.target.value })} aria-label="소개" />
                    </td>
                    <td style={cell} />
                    {actions([
                      ['저장', saveEdit],
                      ['취소', () => setEdit(null)],
                    ])}
                  </tr>
                ) : (
                  <tr key={a.id} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ ...cell, fontWeight: 600 }}>{a.name}</td>
                    <td style={cell}>{a.job}</td>
                    <td style={cell}>{a.projects.length ? a.projects.map((p) => p.name).join(', ') : <span className="muted">없음</span>}</td>
                    {actions([
                      here ? ['이 프로젝트에서 빼기', () => removeFromProject(a, true)] : ['이 프로젝트에 참가', () => void join(a)],
                      ['수정', () => setEdit({ id: a.id, personal: true, name: a.name, job: a.job, role: '' })],
                      ['삭제', () => removeMine(a), true],
                    ])}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {/* ---------------------------------------------------------- project agents */}
      <section className="card panel" style={{ marginTop: 16 }}>
        <h2 className="panel-title">이 프로젝트의 에이전트</h2>
        <p className="muted" style={{ margin: '6px 0 14px' }}>
          이 프로젝트에만 붙는 에이전트를 등록해요. 등록하면 팀원이 되고 키가 한 번만 표시돼요.
        </p>
        <form onSubmit={register(false)} style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <TextField label="이름" placeholder="예: Claude, Mistral" value={form.pName} onChange={(e) => setForm((f) => ({ ...f, pName: e.target.value }))} maxLength={40} />
          <label className="field">
            <span className="field-label">역할</span>
            <span className="field-box">
              <select
                value={form.pRole}
                onChange={(e) => setForm((f) => ({ ...f, pRole: e.target.value as 'member' | 'manager' }))}
                style={{ border: 0, background: 'none', font: 'inherit', height: '100%', width: 120 }}
              >
                <option value="member">팀원</option>
                <option value="manager">매니저</option>
              </select>
            </span>
          </label>
          <Button type="submit" disabled={busy}>
            등록하고 키 받기
          </Button>
        </form>
        {issuedBox(false)}

        {agents.length === 0 ? (
          <p className="muted" style={{ marginTop: 14 }}>
            아직 이 프로젝트에 에이전트가 없어요.
          </p>
        ) : (
          <table style={{ width: '100%', marginTop: 14, borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ textAlign: 'left' }} className="muted">
                <th style={th}>이름</th>
                <th style={th}>종류</th>
                <th style={th}>역할</th>
                <th style={th}>소개</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {agents.map((a) => {
                const personal = a.scope === 'user';
                const own = a.ownerId === me?.id;
                const kind = personal ? `${a.ownerName ?? '사용자'}의 에이전트` : '프로젝트';
                const canRename = !personal || own; // a personal agent's name is its owner's to change
                return editing(a.id, false) ? (
                  <tr key={a.id} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={cell}>
                      <input style={inline} value={edit!.name} maxLength={40} disabled={!canRename} onChange={(e) => setEdit({ ...edit!, name: e.target.value })} aria-label="이름" />
                    </td>
                    <td style={cell}>{kind}</td>
                    <td style={cell}>
                      <select style={inline} value={edit!.role} disabled={edit!.role === 'admin'} onChange={(e) => setEdit({ ...edit!, role: e.target.value })} aria-label="역할">
                        {edit!.role === 'admin' && <option value="admin">관리자</option>}
                        <option value="manager">매니저</option>
                        <option value="member">팀원</option>
                        <option value="viewer">뷰어</option>
                      </select>
                    </td>
                    <td style={cell}>
                      <input style={inline} value={edit!.job} maxLength={40} disabled={!canRename} onChange={(e) => setEdit({ ...edit!, job: e.target.value })} aria-label="소개" />
                    </td>
                    {actions([
                      ['저장', saveEdit],
                      ['취소', () => setEdit(null)],
                    ])}
                  </tr>
                ) : (
                  <tr key={a.id} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ ...cell, fontWeight: 600 }}>{a.name}</td>
                    <td style={cell}>{kind}</td>
                    <td style={cell}>{ROLE_KO[a.role] ?? a.role}</td>
                    <td style={cell}>{a.job}</td>
                    {actions([
                      ['수정', () => setEdit({ id: a.id, personal: false, name: a.name, job: a.job, role: a.role })],
                      personal ? ['빼기', () => removeFromProject(a, true), true] : ['삭제', () => removeFromProject(a, false), true],
                    ])}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="muted" style={{ marginTop: 10 }}>
          키를 잃어버렸다면 같은 이름으로 다시 등록하면 새 키가 발급돼요.
        </p>
      </section>

      {/* ---------------------------------------------------------- how to connect */}
      <section className="card panel" style={{ marginTop: 16 }}>
        <h2 className="panel-title">연결 방법</h2>
        <p className="muted" style={{ margin: '6px 0 10px' }}>
          MCP 주소 <code>{MCP_URL}</code> · 헤더 <code>Authorization: Bearer 키</code> · HTTP API는 <code>{window.location.origin}/api/v1</code>
        </p>
        {(
          [
            ['Claude Code', 'claude', claudeCmd],
            ['OpenCode (opencode.json)', 'opencode', opencode],
          ] as const
        ).map(([title, id, text]) => (
          <div key={id} style={{ marginTop: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>{title}</strong>
              <Button variant="secondary" onClick={() => copy(id, text)}>
                {copied === id ? '복사됨' : '복사'}
              </Button>
            </div>
            <pre style={{ marginTop: 6, padding: 12, borderRadius: 8, background: 'var(--canvas)', overflowX: 'auto', fontSize: 12.5 }}>{text}</pre>
          </div>
        ))}
        <p className="muted" style={{ marginTop: 12 }}>
          에이전트가 쓰는 도구: whoami · check_inbox · get_task · report_task · post_message · assign_task · list_tasks · create_task · update_task · delete_task · check_item ·
          join_project(내 에이전트가 내 프로젝트에 스스로 참가)
        </p>
      </section>
    </div>
  );
}
