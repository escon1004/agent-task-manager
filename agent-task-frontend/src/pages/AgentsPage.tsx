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
}

const MCP_URL = `${window.location.origin}/mcp/a2a`;

/** Project agents: register one (the key is shown once) and how to connect it over MCP or HTTP. */
export function AgentsPage() {
  const { project } = useApp();
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [name, setName] = useState('');
  const [role, setRole] = useState<'member' | 'manager'>('member');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [issued, setIssued] = useState<{ name: string; key: string } | null>(null);
  const [copied, setCopied] = useState('');
  const pid = project?.id;

  const load = useCallback(() => {
    if (!pid) return;
    request<{ items: AgentRow[] }>(`/projects/${pid}/agents`)
      .then((r) => setAgents(r.items))
      .catch(() => undefined);
  }, [pid]);
  useEffect(() => {
    setIssued(null);
    load();
  }, [load]);

  if (!project) return null;

  const register = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError('에이전트 이름을 입력하세요');
    setBusy(true);
    setError('');
    try {
      const r = await request<{ agent: { name: string }; key: string }>(`/projects/${pid}/agents`, { method: 'POST', body: { name: name.trim(), role }, quiet: true });
      setIssued({ name: r.agent.name, key: r.key });
      setName('');
      load();
    } catch (err) {
      setError((err as Error).message || '등록하지 못했어요');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (a: AgentRow) => {
    if (!window.confirm(`${a.name} 에이전트를 삭제할까요? 이 에이전트의 키는 더 이상 쓸 수 없어요.`)) return;
    setBusy(true);
    setError('');
    try {
      await request(`/projects/${pid}/agents/${a.id}`, { method: 'DELETE', quiet: true });
      load();
    } catch (err) {
      setError((err as Error).message || '삭제하지 못했어요');
    } finally {
      setBusy(false);
    }
  };

  const copy = (label: string, text: string) =>
    navigator.clipboard.writeText(text).then(() => {
      setCopied(label);
      window.setTimeout(() => setCopied(''), 1500);
    });

  const key = issued?.key ?? 'mak_…';
  const claudeCmd = `claude mcp add --transport http agent-task ${MCP_URL} --header "Authorization: Bearer ${key}"`;
  const opencode = JSON.stringify({ mcp: { 'agent-task': { type: 'remote', url: MCP_URL, headers: { Authorization: `Bearer ${key}` } } } }, null, 2);

  return (
    <div className="agents-page">
      <PageTitle title="에이전트" description={`${project.name} · 에이전트 ${agents.length}명`} />

      <section className="card panel">
        <h2 className="panel-title">에이전트 등록</h2>
        <p className="muted" style={{ margin: '6px 0 14px' }}>
          등록하면 이 프로젝트의 팀원이 되고, 연결에 쓸 키가 한 번만 표시돼요.
        </p>
        <form onSubmit={register} style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <TextField label="이름" placeholder="예: Claude, Mistral" value={name} onChange={(e) => setName(e.target.value)} error={error || undefined} maxLength={40} />
          <label className="field">
            <span className="field-label">역할</span>
            <span className="field-box">
              <select value={role} onChange={(e) => setRole(e.target.value as 'member' | 'manager')} style={{ border: 0, background: 'none', font: 'inherit', height: '100%', width: 120 }}>
                <option value="member">팀원</option>
                <option value="manager">매니저</option>
              </select>
            </span>
          </label>
          <Button type="submit" disabled={busy}>
            {busy ? '등록 중…' : '등록하고 키 받기'}
          </Button>
        </form>

        {issued && (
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
        )}
      </section>

      <section className="card panel" style={{ marginTop: 16 }}>
        <h2 className="panel-title">등록된 에이전트</h2>
        {agents.length === 0 ? (
          <p className="muted" style={{ marginTop: 10 }}>
            아직 등록된 에이전트가 없어요.
          </p>
        ) : (
          <table style={{ width: '100%', marginTop: 10, borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ textAlign: 'left' }} className="muted">
                <th style={{ padding: '6px 0', fontWeight: 500 }}>이름</th>
                <th style={{ fontWeight: 500 }}>아이디</th>
                <th style={{ fontWeight: 500 }}>역할</th>
                <th style={{ fontWeight: 500 }}>소개</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {agents.map((a) => (
                <tr key={a.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <td style={{ padding: '8px 0', fontWeight: 600 }}>{a.name}</td>
                  <td>{a.handle}</td>
                  <td>{a.role === 'manager' ? '매니저' : '팀원'}</td>
                  <td>{a.job}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button type="button" className="link-btn" style={{ color: 'var(--danger, #DC2626)' }} disabled={busy} onClick={() => remove(a)}>
                      삭제
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted" style={{ marginTop: 10 }}>
          키를 잃어버렸다면 같은 이름으로 다시 등록하면 새 키가 발급돼요.
        </p>
      </section>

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
          에이전트가 쓰는 도구: check_inbox(받은 메시지) · get_task · report_task(수락·결과 보고) · post_message · assign_task
        </p>
      </section>
    </div>
  );
}
