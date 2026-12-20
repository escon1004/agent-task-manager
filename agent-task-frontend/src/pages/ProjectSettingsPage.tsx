import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Project } from '../api/types';
import { Button, PageTitle } from '../components/ui';
import { useApp } from '../store/AppContext';
import '../components/project/modal.css';
import './pages.css';

const COLORS = ['#6366F1', '#0EA5E9', '#10B981', '#F59E0B', '#EC4899', '#8B5CF6'];

export function ProjectSettingsPage() {
  const { project } = useApp();
  if (!project) return null;
  return <ProjectSettings key={project.id} project={project} />;
}

function ProjectSettings({ project }: { project: Project }) {
  const navigate = useNavigate();
  const { updateProject, deleteProject } = useApp();
  const [name, setName] = useState(project.name);
  const [desc, setDesc] = useState(project.description ?? '');
  const [start, setStart] = useState(project.start ?? '');
  const [end, setEnd] = useState(project.end ?? '');
  const [color, setColor] = useState(project.color);
  const [confirmName, setConfirmName] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [deleteError, setDeleteError] = useState('');

  const dateError = start && end && start > end ? '종료일이 시작일보다 빨라요' : '';
  const dirty =
    name.trim() !== project.name ||
    desc !== (project.description ?? '') ||
    start !== (project.start ?? '') ||
    end !== (project.end ?? '') ||
    color !== project.color;

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 2000);
    return () => window.clearTimeout(timer);
  }, [saved]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setSaveError('프로젝트 이름을 입력하세요');
    if (dateError) return setSaveError(dateError);
    setSaving(true);
    setSaveError('');
    setSaved(false);
    const patch: Parameters<typeof updateProject>[1] = {};
    if (name.trim() !== project.name) patch.name = name.trim();
    if (desc !== (project.description ?? '')) patch.description = desc;
    if (start !== (project.start ?? '')) patch.start = start;
    if (end !== (project.end ?? '')) patch.end = end;
    if (color !== project.color) patch.color = color;
    try {
      const updated = await updateProject(project.id, patch);
      setName(updated.name);
      setDesc(updated.description ?? '');
      setStart(updated.start ?? '');
      setEnd(updated.end ?? '');
      setColor(updated.color);
      setSaved(true);
    } catch (err) {
      setSaveError((err as Error).message || '저장하지 못했어요');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (confirmName !== project.name) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await deleteProject(project.id);
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setDeleteError((err as Error).message || '삭제하지 못했어요');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="project-settings-page">
      <PageTitle title="프로젝트 설정" description={project.name} />

      <section className="card panel">
        <h2 className="panel-title">프로젝트 정보</h2>
        <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 18, marginTop: 16 }}>
          <label className="np-field">
            <span className="np-label">프로젝트 이름 <em>*</em></span>
            <input
              className="np-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={50}
              required
            />
            {!name.trim() && <span className="field-error">프로젝트 이름을 입력하세요</span>}
          </label>
          <label className="np-field">
            <span className="np-label">설명</span>
            <textarea
              className="np-input np-textarea"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              maxLength={500}
            />
          </label>
          <div className="np-field">
            <span className="np-label">기간 (선택)</span>
            <div className="np-dates">
              <input type="date" className="np-input" value={start} onChange={(e) => setStart(e.target.value)} aria-label="시작일" />
              <span className="muted">–</span>
              <input type="date" className="np-input" value={end} onChange={(e) => setEnd(e.target.value)} aria-label="종료일" />
              {(start || end) && (
                <button type="button" className="link-btn" onClick={() => { setStart(''); setEnd(''); }}>지우기</button>
              )}
            </div>
            {dateError && <span className="field-error">{dateError}</span>}
          </div>
          <div className="np-field">
            <span className="np-label">색상</span>
            <div className="np-colors">
              {COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`np-color ${c === color ? 'on' : ''}`}
                  style={{ background: c, color: c }}
                  onClick={() => setColor(c)}
                  aria-label={`색상 ${c}`}
                  aria-pressed={c === color}
                />
              ))}
            </div>
          </div>
          {saveError && <span className="field-error">{saveError}</span>}
          {saved && <span style={{ color: 'var(--primary)', fontSize: 13 }}>저장했어요</span>}
          <div>
            <Button type="submit" disabled={!dirty || saving || !name.trim() || !!dateError}>
              {saving ? '저장 중…' : '저장'}
            </Button>
          </div>
        </form>
      </section>

      <section className="card panel" style={{ marginTop: 16 }}>
        <h2 className="panel-title">프로젝트 삭제</h2>
        <p style={{ color: 'var(--danger)', margin: '8px 0 16px' }}>
          삭제하면 Task·댓글·팀원 배정이 모두 사라지고 되돌릴 수 없어요.
        </p>
        <label className="np-field">
          <span className="np-label">확인용 프로젝트 이름</span>
          <input
            className="np-input"
            value={confirmName}
            onChange={(e) => setConfirmName(e.target.value)}
            placeholder={project.name}
            autoComplete="off"
          />
        </label>
        {deleteError && <p className="field-error">{deleteError}</p>}
        <div style={{ marginTop: 16 }}>
          <Button
            onClick={remove}
            disabled={deleting || confirmName !== project.name}
            style={{ background: 'var(--danger)', borderColor: 'var(--danger)' }}
          >
            {deleting ? '삭제 중…' : '프로젝트 삭제'}
          </Button>
        </div>
      </section>
    </div>
  );
}
