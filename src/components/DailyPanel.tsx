import { useEffect, useMemo, useState } from 'react';
import { dayToDate, fetchPuzzle, type PuzzleRow } from '../utils/dailyCatalog';
import { NO_PROGRESS, resultLine, shareText, type DailyProgress, type DailyStats, type PuzzleProgress } from '../utils/dailyProgress';
import { openVault, type VaultContents } from '../utils/dailyVault';
import { ShareButton } from './ShareButton';

interface Props {
  /** Oldest first; the last one is today's. */
  released: PuzzleRow[];
  progress: DailyProgress;
  stats: DailyStats;
  /** The puzzle on the bench, if any. */
  openId: number | null;
  error?: string;
  /** Your own file, set aside when a puzzle was opened. */
  shelvedFile: string | null;
  onOpen: (id: number) => void;
  onRestoreFile: () => void;
  onClose: () => void;
}

type Show = 'all' | 'unsolved' | 'solved';

const shortDate = (day: string) => dayToDate(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const longDate = (day: string) =>
  dayToDate(day).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

function StateMark({ progress }: { progress: PuzzleProgress }) {
  if (progress.solvedAt) return <span className="txt-matrix" title="solved">✓</span>;
  if (progress.startedAt) return <span className="txt-amber" title="started">◐</span>;
  return <span className="txt-bone-4" title="not started">○</span>;
}

export function DailyPanel({ released, progress, stats, openId, error, shelvedFile, onOpen, onRestoreFile, onClose }: Props) {
  const current = released.at(-1);
  const [filter, setFilter] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [level, setLevel] = useState('any');
  const [selectedId, setSelectedId] = useState<number | undefined>(openId ?? current?.id);

  const rows = useMemo(() => {
    const text = filter.trim().toLowerCase();
    return released
      .filter((row) => {
        const solved = progress[row.id]?.solvedAt != null;
        if (show !== 'all' && solved !== (show === 'solved')) return false;
        if (level !== 'any' && row.difficulty !== level) return false;
        return !text || `#${row.id} ${row.title} ${row.blurb} ${shortDate(row.date)}`.toLowerCase().includes(text);
      })
      .reverse();
  }, [released, progress, filter, show, level]);

  const selected = released.find((row) => row.id === selectedId);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="panel daily-panel overflow-hidden flex flex-col"
        role="dialog"
        aria-label="Daily puzzles"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="panel-header">
          <span>›_ daily puzzles · {released.length} so far</span>
          <button onClick={onClose} className="btn-ghost btn py-0! px-2! text-[10px]!">close [esc]</button>
        </div>

        <div className="px-4 py-2 border-b flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px]" style={{ borderColor: 'var(--color-line)' }}>
          <span className="txt-bone-3">solved <span className="txt-bone-0">{stats.solved}/{released.length}</span></span>
          <span className="txt-bone-3">streak <span className="txt-amber">{stats.streak}</span></span>
          <span className="txt-bone-3">best <span className="txt-bone-0">{stats.best}</span></span>
          <span className="flex flex-wrap items-center gap-2 ml-auto">
            <input type="text" aria-label="Filter puzzles" placeholder="filter" value={filter} onChange={(e) => setFilter(e.target.value)} className="w-36" />
            <select aria-label="Difficulty" value={level} onChange={(e) => setLevel(e.target.value)}>
              <option value="any">any level</option>
              <option value="easy">easy</option>
              <option value="medium">medium</option>
              <option value="hard">hard</option>
            </select>
            <select aria-label="Progress" value={show} onChange={(e) => setShow(e.target.value as Show)}>
              <option value="all">all</option>
              <option value="unsolved">unsolved</option>
              <option value="solved">solved</option>
            </select>
          </span>
        </div>

        {shelvedFile && (
          <div className="px-4 py-2 border-b flex items-center gap-3 text-[11px]" style={{ borderColor: 'var(--color-line)' }}>
            <span className="txt-bone-3 truncate">Your file is set aside: <span className="txt-bone-1">{shelvedFile}</span></span>
            <button type="button" className="btn py-0.5! ml-auto" onClick={onRestoreFile}>back to it</button>
          </div>
        )}

        <div className="daily-columns">
          <div className="daily-list">
            {rows.length === 0 && (
              <div className="p-6 txt-bone-4 text-[11px] italic">
                {released.length === 0 ? `// couldn’t load the puzzles${error ? `: ${error}` : ''}` : '// nothing matches'}
              </div>
            )}
            {rows.map((row) => (
              <button
                key={row.id}
                type="button"
                className="daily-row"
                aria-current={row.id === selectedId}
                onClick={() => setSelectedId(row.id)}
                onDoubleClick={() => onOpen(row.id)}
              >
                <StateMark progress={progress[row.id] ?? NO_PROGRESS} />
                <span className="txt-bone-4 w-8 shrink-0">#{row.id}</span>
                <span className="truncate flex-1 txt-bone-1">{row.title}</span>
                <span className={`daily-level ${row.difficulty} text-[10px]`}>{row.difficulty}</span>
                <span className="txt-bone-4 text-[10px] w-14 text-right shrink-0">
                  {row.id === current?.id ? <span className="txt-amber">today</span> : shortDate(row.date)}
                </span>
              </button>
            ))}
          </div>

          <div className="daily-detail">
            {selected ? (
              <Detail
                key={selected.id}
                row={selected}
                progress={progress[selected.id] ?? NO_PROGRESS}
                streak={stats.streak}
                isOpen={selected.id === openId}
                onOpen={() => onOpen(selected.id)}
                onClose={onClose}
              />
            ) : (
              <div className="txt-bone-4 text-[11px] italic">// pick a puzzle on the left</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

interface DetailProps {
  row: PuzzleRow;
  progress: PuzzleProgress;
  streak: number;
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
}

function Detail({ row, progress, streak, isOpen, onOpen, onClose }: DetailProps) {
  const solved = progress.solvedAt != null;
  return (
    <div className="flex flex-col gap-3 min-h-full">
      <div>
        <div className="text-[18px] txt-amber leading-tight">{row.title}</div>
        <div className="text-[11px] txt-bone-3 mt-1">
          #{row.id} · {longDate(row.date)} · <span className={`daily-level ${row.difficulty}`}>{row.difficulty}</span>
        </div>
      </div>
      <p className="text-[12px] txt-bone-1 m-0">{row.blurb}</p>
      {(progress.startedAt || solved) && (
        <div className="text-[11px] txt-bone-3">
          {solved ? <span className="txt-matrix">solved</span> : 'in progress'} · {resultLine(progress)}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`btn ${solved ? '' : 'btn-primary'}`} onClick={isOpen ? onClose : onOpen}>
          {isOpen ? 'back to it' : solved ? 'open again' : progress.startedAt ? 'continue' : 'play'}
        </button>
        {solved && <ShareButton text={shareText(row, progress, streak, location.origin)} />}
      </div>
      {solved && progress.key != null && <WriteUp id={row.id} answer={progress.key} />}
    </div>
  );
}

type Tab = 'writeup' | 'source' | 'solver';

const TABS: { id: Tab; label: string }[] = [
  { id: 'writeup', label: 'how it works' },
  { id: 'source', label: 'original source' },
  { id: 'solver', label: 'one solution' },
];

function WriteUp({ id, answer }: { id: number; answer: string }) {
  const [tab, setTab] = useState<Tab>('writeup');
  const [contents, setContents] = useState<VaultContents | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchPuzzle(id)
      .then((puzzle) => openVault(puzzle.vault, answer))
      .then(
        (opened) => {
          if (cancelled) return;
          if (opened) setContents(opened);
          else setError('the saved key no longer opens this puzzle');
        },
        (e: unknown) => {
          if (!cancelled) setError(e instanceof Error ? e.message : String(e));
        },
      );
    return () => {
      cancelled = true;
    };
  }, [id, answer]);

  if (error) return <div className="text-[11px] txt-rust">Couldn’t open the write-up: {error}</div>;
  if (!contents) return <div className="text-[11px] txt-bone-4 italic">// unlocking…</div>;

  return (
    <div className="flex flex-col min-h-0">
      <div className="text-[11px] txt-bone-3 mb-1">
        key <span className="txt-matrix">{contents.key}</span> · {contents.technique}
      </div>
      <div className="border-b" role="tablist" style={{ borderColor: 'var(--color-line)' }}>
        {TABS.map(({ id: tabId, label }) => (
          <button
            key={tabId}
            type="button"
            role="tab"
            aria-selected={tab === tabId}
            className={`tab ${tab === tabId ? 'active' : ''}`}
            onClick={() => setTab(tabId)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'writeup' ? (
        <div className="daily-writeup">{contents.writeup}</div>
      ) : (
        <pre className="daily-code">{contents[tab]}</pre>
      )}
    </div>
  );
}
