import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { GanttChart, MobileGantt } from '../components/task/GanttChart';
import { Button, PageTitle, Segmented } from '../components/ui';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { useApp } from '../store/AppContext';
import './pages.css';

type Scale = 'day' | 'week' | 'month';
const SCALE = {
  day: { days: 14, dayW: 64 },
  week: { days: 28, dayW: 38 },
  month: { days: 42, dayW: 22 },
} as const;

export function GanttPage() {
  const bp = useBreakpoint();
  const navigate = useNavigate();
  const { project, tasks } = useApp();
  const [scale, setScale] = useState<Scale>('week');
  const open = (id: string) => navigate(`/kanban/task/${id}`);
  if (!project) return null;
  // the chart starts on the 1st of the current month (local date)
  // the chart always shows today: it starts on the Monday of last week (day view: this week's Monday)
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const monday = new Date();
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const lastMonday = new Date(monday);
  lastMonday.setDate(lastMonday.getDate() - 7);
  const startOf = (sc: Scale) => iso(sc === 'day' ? monday : lastMonday);
  const md = (s: string, add = 0) => {
    const d = new Date(s + 'T00:00:00');
    d.setDate(d.getDate() + add);
    return `${d.getMonth() + 1}월 ${d.getDate()}일`;
  };

  if (bp === 'mobile') {
    const mScale = scale === 'month' ? 'week' : scale;
    return (
      <div className="m-gantt-page">
        <div className="m-page-title">
          <div>
            <h1>간트 차트</h1>
            <p>12.1 – 12.14</p>
          </div>
          <Segmented<Scale>
            value={mScale}
            onChange={setScale}
            options={[
              { value: 'day', label: '일' },
              { value: 'week', label: '주' },
            ]}
          />
        </div>
        <MobileGantt tasks={tasks} range={{ start: startOf(mScale), days: 14 }} dayW={mScale === 'day' ? 40 : 24} onOpen={(t) => open(t.id)} />
        <p className="m-hint">가로로 밀어 기간 이동 · 막대를 누르면 Task 상세</p>
      </div>
    );
  }

  const cfg = SCALE[scale];
  return (
    <div className="gantt-page">
      <PageTitle
        title="간트 차트"
        description={`${md(startOf(scale))} – ${md(startOf(scale), cfg.days - 1)} · Task ${tasks.length}개`}
        actions={
          <>
            <Segmented<Scale>
              value={scale}
              onChange={setScale}
              options={[
                { value: 'day', label: '일' },
                { value: 'week', label: '주' },
                { value: 'month', label: '월' },
              ]}
            />
            <Button
              variant="secondary"
              onClick={() => document.querySelector('.g-today')?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' })}
            >
              오늘로 이동
            </Button>
          </>
        }
      />
      <GanttChart tasks={tasks} range={{ start: startOf(scale), days: cfg.days }} dayW={cfg.dayW} onOpen={(t) => open(t.id)} />
      <div className="gantt-legend">
        <span>
          <i className="lg-swatch" style={{ background: '#6366F1' }} /> 진행률
        </span>
        <span>
          <i className="lg-swatch" style={{ background: '#C7D2FE' }} /> 계획 기간
        </span>
        <span>
          <i className="lg-swatch lg-delay" /> 지연
        </span>
        <span>
          <i className="lg-today" /> 오늘
        </span>
        <span>
          <i className="lg-ms" /> 마일스톤 (릴리즈)
        </span>
        <span>⟶ 선행 관계</span>
      </div>
    </div>
  );
}
