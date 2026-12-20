import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import type { Activity, Priority, Task, TaskStatus, TaskThreadMessage } from '../../api/types';
import { dayDiff, delayDays, mmdd, mmddWd, progressOf } from '../../lib/format';
import { useApp } from '../../store/AppContext';
import { Markdown } from '../chat/Markdown';
import { Avatar, Icon, LabelTag, ProgressBar, Select, StatusBadge, STATUS_LABEL } from '../ui';
import { ChecklistAdd, ChecklistItem, taskTone } from './TaskParts';

const PRIORITY: Record<Priority, { label: string; color: string }> = {
  high: { label: '높음', color: '#F97316' },
  medium: { label: '보통', color: '#6366F1' },
  low: { label: '낮음', color: '#9CA3AF' },
};

const THREAD_KIND_LABEL: Record<TaskThreadMessage['kind'], string> = {
  assign: '배정',
  accept: '수락',
  progress: '진행',
  result: '결과',
  reject: '거절',
  done: '완료',
  message: '메시지',
};

const threadTime = (iso: string) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
};

function ThreadMessage({ message }: { message: TaskThreadMessage }) {
  const [expanded, setExpanded] = useState(false);
  const long = message.body.length > 600;
  return (
    <article className={`td-thread-message ${message.kind === 'result' ? 'td-thread-result' : ''}`}>
      <div className="td-thread-meta">
        <strong>{message.from.name}</strong>
        <span>{THREAD_KIND_LABEL[message.kind]}</span>
        <time dateTime={message.createdAt}>{threadTime(message.createdAt)}</time>
      </div>
      <div className={long && !expanded ? 'td-thread-collapsed' : undefined}>
        <Markdown text={message.body} />
      </div>
      {long && (
        <button type="button" className="link-btn td-thread-toggle" onClick={() => setExpanded((value) => !value)}>
          {expanded ? '접기' : '전체 보기'}
        </button>
      )}
    </article>
  );
}

export function TaskDetail({ task, onClose, mobile }: { task: Task; onClose: () => void; mobile?: boolean }) {
  const { userById, toggleChecklist, addChecklistItem, moveTask, refreshTasks } = useApp();
  const commentRef = useRef<HTMLInputElement>(null);
  const done = task.checklist.filter((c) => c.done).length;
  const total = task.checklist.length;
  const pct = progressOf(task);
  const days = dayDiff(task.start, task.end) + 1;
  const assignee = userById(task.assigneeId);
  const late = delayDays(task);
  // activity is loaded per task (GET /tasks/{id}/activities); reload after checklist/status changes
  const [activity, setActivity] = useState<Activity[]>(task.activity);
  const loadedFor = useRef<string | null>(null);
  const [detail, setDetail] = useState<{ id: string; task: Task } | null>(null);
  const [thread, setThread] = useState<TaskThreadMessage[]>([]);
  const [subtaskTitle, setSubtaskTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const doneSig = `${task.status}:${done}/${total}`;
  const current: Task = detail?.id === task.id
    ? { ...task, parentId: detail.task.parentId, parent: detail.task.parent, subtasks: detail.task.subtasks }
    : task;

  useEffect(() => {
    if (mobile) return;
    let live = true;
    // after a local change, give the optimistic PATCH time to land before re-reading
    const changed = loadedFor.current === task.id;
    loadedFor.current = task.id;
    const t = window.setTimeout(
      () =>
        api
          .listTaskActivity(task.id)
          .then((a) => live && setActivity(a))
          .catch(() => undefined),
      changed ? 800 : 0,
    );
    return () => { live = false; window.clearTimeout(t); };
  }, [task.id, doneSig, mobile]);

  useEffect(() => {
    let live = true;
    setDetail(null);
    api
      .getTask(task.id)
      .then((fresh) => { if (live) setDetail({ id: task.id, task: fresh }); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [task.id]);

  useEffect(() => {
    let live = true;
    setThread([]);
    api
      .listTaskThread(task.projectId, task.id)
      .then((items) => { if (live) setThread(items); })
      .catch(() => { if (live) setThread([]); });
    return () => { live = false; };
  }, [task.id, task.projectId]);

  const reloadDetail = async () => {
    const fresh = await api.getTask(task.id);
    setDetail({ id: task.id, task: fresh });
  };

  const removeParent = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.setTaskParent(task.id, null);
      await Promise.all([reloadDetail(), refreshTasks()]);
    } catch {
      // the request wrapper reports permission/server errors
    } finally {
      setBusy(false);
    }
  };

  const addSubtask = async () => {
    const title = subtaskTitle.trim();
    if (!title || busy) return;
    setBusy(true);
    try {
      await api.createSubtask(task, title);
      setSubtaskTitle('');
      await Promise.all([reloadDetail(), refreshTasks()]);
    } catch {
      // keep the input so the user can retry
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`task-detail ${mobile ? 'mobile' : ''}`}>
      <div className="td-top">
        {mobile ? (
          <button type="button" className="td-back" onClick={onClose}>
            <Icon name="chevronLeft" size={20} /> 칸반 보드
          </button>
        ) : (
          <span className="td-crumb">칸반 보드 › {STATUS_LABEL[task.status]}</span>
        )}
        <span style={{ flex: 1 }} />
        <button type="button" className="btn btn-icon" aria-label="더보기">
          <Icon name="more" size={18} strokeWidth={3} />
        </button>
        {!mobile && (
          <button type="button" className="btn btn-icon" onClick={onClose} aria-label="닫기">
            <Icon name="close" size={20} />
          </button>
        )}
      </div>

      <div className="td-body">
        {current.parent && (
          <div className="td-parent">
            <Link to={`/kanban/task/${current.parent.id}`}>상위 Task: {current.parent.title}</Link>
            <button type="button" className="link-btn" onClick={() => void removeParent()} disabled={busy}>
              최상위로 빼기
            </button>
          </div>
        )}
        <LabelTag label={task.label} />
        <h2 className="td-title">{task.title}</h2>

        <dl className="td-props">
          <dt>상태</dt>
          <dd>
            <Select<TaskStatus>
              value={task.status}
              options={(['todo', 'progress', 'review', 'done'] as TaskStatus[]).map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
              onChange={(s) => moveTask(task.id, s)}
              render={() => <StatusBadge status={task.status} caret onClick={() => undefined} />}
            />
          </dd>
          <dt>담당자</dt>
          <dd className="td-person">
            <Avatar user={assignee} size={20} /> {assignee?.name}
          </dd>
          <dt>기간</dt>
          <dd>
            {mobile ? `${mmdd(task.start)} – ${mmdd(task.end)}` : `${mmddWd(task.start)} – ${mmddWd(task.end)}`} · {days}일
            {late > 0 && <span className="text-danger"> · D+{late}</span>}
          </dd>
          {!mobile && (
            <>
              <dt>우선순위</dt>
              <dd className="td-person">
                <span className="dot" style={{ background: PRIORITY[task.priority].color }} /> {PRIORITY[task.priority].label}
              </dd>
              <dt>참여자</dt>
              <dd className="td-person">
                <span className="avatar-stack">
                  {task.participantIds.map((id) => (
                    <Avatar key={id} user={userById(id)} size={20} />
                  ))}
                </span>
                <button type="button" className="td-add-person" aria-label="참여자 추가">
                  <Icon name="plus" size={10} />
                </button>
              </dd>
            </>
          )}
        </dl>

        <section className="td-progress">
          <div className="td-row">
            <h3>진행률</h3>
            <strong className="td-pct">{pct}%</strong>
          </div>
          <ProgressBar value={pct} tone={taskTone(task)} height={8} />
          <p className="td-note">
            체크리스트 {total}개 중 {done}개 완료 · 자동 계산
          </p>
        </section>

        <section>
          <div className="td-row">
            <h3>
              체크리스트{' '}
              <span className="td-count">
                {done}/{total}
              </span>
            </h3>
            {!mobile && (
              <button type="button" className="link-btn" onClick={() => document.querySelector<HTMLInputElement>('.check-add input')?.focus()}>
                + 항목 추가
              </button>
            )}
          </div>
          <ul className="checklist">
            {task.checklist.map((c) => (
              <ChecklistItem key={c.id} item={c} onToggle={() => toggleChecklist(task.id, c.id)} />
            ))}
          </ul>
          <ChecklistAdd compact={mobile} onAdd={(t) => addChecklistItem(task.id, t)} />
        </section>

        {!current.parentId && (
          <section className="td-subtasks">
            <div className="td-row">
              <h3>하위 Task</h3>
              <span className="td-count">{current.subtasks?.length ?? 0}</span>
            </div>
            <ul className="td-subtask-list">
              {(current.subtasks ?? []).map((subtask) => (
                <li key={subtask.id}>
                  <Link to={`/kanban/task/${subtask.id}`} className="td-subtask-link">
                    <span className="td-subtask-status">{STATUS_LABEL[subtask.status]}</span>
                    <span className="td-subtask-title">{subtask.title}</span>
                    <span className="td-subtask-assignee">{userById(subtask.assigneeId)?.name ?? ''}</span>
                  </Link>
                </li>
              ))}
            </ul>
            <form
              className="td-subtask-add"
              onSubmit={(event) => {
                event.preventDefault();
                void addSubtask();
              }}
            >
              <input
                value={subtaskTitle}
                onChange={(event) => setSubtaskTitle(event.target.value)}
                placeholder="하위 Task 제목"
                aria-label="하위 Task 제목"
              />
              <button type="submit" className="btn btn-secondary" disabled={busy || !subtaskTitle.trim()}>
                추가
              </button>
            </form>
          </section>
        )}

        <section className="td-thread">
          <h3>스레드</h3>
          {thread.length === 0 ? (
            <p className="td-note">아직 스레드가 없어요</p>
          ) : (
            thread.map((message) => <ThreadMessage key={message.id} message={message} />)
          )}
        </section>

        {!mobile && (
          <section className="td-activity">
            <h3>활동</h3>
            {activity.length === 0 && <p className="td-note">아직 활동이 없어요</p>}
            {activity.map((a) => (
              <div key={a.id} className="td-act">
                <Avatar user={userById(a.userId)} size={18} />
                <span className="td-act-text">{a.text}</span>
                <span className="td-note">{a.at}</span>
              </div>
            ))}
          </section>
        )}
      </div>
      <div className="td-comment">
        <input ref={commentRef} placeholder="댓글 입력... (@로 팀원 언급)" aria-label="댓글" />
      </div>
    </div>
  );
}
