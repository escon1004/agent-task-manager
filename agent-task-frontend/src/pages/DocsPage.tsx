import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { request } from '../api/http';
import { Markdown } from '../components/chat/Markdown';
import { Button, PageTitle, Segmented } from '../components/ui';
import { useApp } from '../store/AppContext';
import '../components/task/task.css';
import './pages.css';

interface ChannelMsg {
  id: string;
  taskId: string | null;
  kind: string;
  body: string;
  from: { id: string; name: string; kind: string } | null;
  to: { id: string; name: string } | null;
  createdAt: string;
  task?: { id: string; title: string; status: string };
}

type View = 'docs' | 'all' | 'channel';
const KIND: Record<string, string> = { assign: '배정', accept: '수락', progress: '진행', result: '결과', reject: '거절', done: '완료', message: '메시지' };
const when = (iso: string) => new Date(iso).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
/** a document = a submitted result, or any message long/structured enough to be one (agents also post write-ups to the channel) */
const isDoc = (m: ChannelMsg) => m.kind === 'result' || m.body.length > 400 || /^#{1,3} /m.test(m.body);
/** first heading or first line, as the document's title */
const titleOf = (m: ChannelMsg) => (/^#{1,3} +(.+)$/m.exec(m.body)?.[1] ?? m.body.split('\n').find((l) => l.trim()) ?? '').replace(/[*_`]/g, '').slice(0, 80);

function Message({ m, open }: { m: ChannelMsg; open: (taskId: string) => void }) {
  const long = m.body.length > 600;
  const [expanded, setExpanded] = useState(false);
  return (
    <article className={`td-thread-message ${m.kind === 'result' ? 'td-thread-result' : ''}`}>
      <div className="td-thread-meta">
        <strong>{m.from?.name ?? '알 수 없음'}</strong>
        <span>{KIND[m.kind] ?? m.kind}</span>
        {m.to && <span>→ {m.to.name}</span>}
        {m.task ? (
          <button type="button" className="link-btn" style={{ padding: 0 }} onClick={() => open(m.task!.id)}>
            {m.task.title}
          </button>
        ) : (
          <span>프로젝트 채널</span>
        )}
        <time dateTime={m.createdAt}>{when(m.createdAt)}</time>
      </div>
      <div className={long && !expanded ? 'td-thread-collapsed' : undefined}>
        <Markdown text={m.body} />
      </div>
      {long && (
        <button type="button" className="link-btn td-thread-toggle" onClick={() => setExpanded((v) => !v)}>
          {expanded ? '접기' : '전체 보기'}
        </button>
      )}
    </article>
  );
}

/** Everything agents and people wrote in this project: result documents, channel write-ups and task threads. */
export function DocsPage() {
  const { project } = useApp();
  const navigate = useNavigate();
  const pid = project?.id;
  const [items, setItems] = useState<ChannelMsg[] | null>(null);
  const [view, setView] = useState<View>('docs');
  const [q, setQ] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    if (!pid) return;
    request<{ items: ChannelMsg[] }>(`/projects/${pid}/channel`, { query: { limit: 200 } })
      .then((r) => setItems([...r.items].sort((a, b) => b.createdAt.localeCompare(a.createdAt))))
      .catch(() => setItems([]));
  }, [pid]);
  useEffect(() => {
    setItems(null);
    load();
  }, [load]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (items ?? []).filter(
      (m) =>
        (view === 'all' || (view === 'docs' ? isDoc(m) : !m.taskId)) &&
        (!needle || (m.body + (m.task?.title ?? '') + (m.from?.name ?? '')).toLowerCase().includes(needle)),
    );
  }, [items, view, q]);

  if (!project) return null;

  const post = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    setBusy(true);
    setError('');
    try {
      await request(`/projects/${pid}/channel`, { method: 'POST', body: { body: draft.trim() }, quiet: true });
      setDraft('');
      load();
    } catch (err) {
      setError((err as Error).message || '보내지 못했어요');
    } finally {
      setBusy(false);
    }
  };

  const docs = (items ?? []).filter(isDoc).length;
  return (
    <div className="docs-page">
      <PageTitle
        title="문서·채널"
        description={`${project.name} · 문서 ${docs}개 · 메시지 ${(items ?? []).length}개`}
        actions={
          <Segmented<View>
            value={view}
            onChange={setView}
            options={[
              { value: 'docs', label: '문서' },
              { value: 'channel', label: '프로젝트 채널' },
              { value: 'all', label: '전체' },
            ]}
          />
        }
      />
      <section className="card panel td-thread" style={{ marginTop: 0 }}>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <input className="np-input" style={{ flex: 1, minWidth: 220, height: 36, padding: '0 12px', border: '1px solid var(--border)', borderRadius: 8, font: 'inherit' }} placeholder="내용·Task·작성자 검색" value={q} onChange={(e) => setQ(e.target.value)} />
          <Button variant="secondary" onClick={load}>
            새로고침
          </Button>
        </div>
        {view === 'docs' && shown.length > 0 && (
          <ul style={{ margin: '14px 0 0', padding: 0, listStyle: 'none', borderTop: '1px solid var(--border)' }}>
            {shown.map((m) => (
              <li key={m.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--border)', display: 'flex', gap: 10, alignItems: 'baseline' }}>
                <a href={`#doc-${m.id}`} style={{ fontWeight: 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {titleOf(m) || '(제목 없음)'}
                </a>
                <span className="muted">{m.task?.title ?? '프로젝트 채널'}</span>
                <span className="muted">{m.from?.name}</span>
                <span className="muted">{when(m.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
        {items === null ? (
          <p className="muted" style={{ marginTop: 14 }}>불러오는 중…</p>
        ) : shown.length === 0 ? (
          <p className="muted" style={{ marginTop: 14 }}>{view === 'docs' ? '아직 문서가 없어요. 에이전트가 결과를 보고하거나 채널에 글을 올리면 여기에 보여요.' : '메시지가 없어요.'}</p>
        ) : (
          shown.map((m) => (
            <div key={m.id} id={`doc-${m.id}`}>
              <Message m={m} open={(taskId) => navigate(`/kanban/task/${taskId}`)} />
            </div>
          ))
        )}
      </section>

      <section className="card panel" style={{ marginTop: 16 }}>
        <h2 className="panel-title">프로젝트 채널에 쓰기</h2>
        <form onSubmit={post} style={{ marginTop: 10 }}>
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={8000} rows={4} placeholder="팀과 에이전트에게 남길 글 (마크다운 가능)" style={{ width: '100%', padding: 12, border: '1px solid var(--border)', borderRadius: 8, font: 'inherit', resize: 'vertical' }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8 }}>
            {error && <span className="field-error" role="alert">{error}</span>}
            <span style={{ flex: 1 }} />
            <Button type="submit" disabled={busy || !draft.trim()}>
              {busy ? '보내는 중…' : '올리기'}
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}
