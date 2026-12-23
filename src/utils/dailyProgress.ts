import type { ProjectFile } from '../types';
import type { PuzzleRow } from './dailyCatalog';

const STORAGE_KEY = 'jsdecloak.daily.v1';

export interface PuzzleProgress {
  /** First run, guess or hint. Opening a puzzle doesn't start the clock. */
  startedAt?: number;
  /** Distinct wrong keys, oldest first. */
  tries: string[];
  /** How many hints have been revealed. */
  hints: number;
  solvedAt?: number;
  /** The key that worked. Kept so the write-up can be opened again. */
  key?: string;
  /** Solved while it was the current daily. Only these count towards a streak. */
  onDay?: boolean;
  /** The brief that explains what to do has been shown. */
  briefed?: boolean;
}

export type DailyProgress = Record<string, PuzzleProgress>;

export const NO_PROGRESS: PuzzleProgress = { tries: [], hints: 0 };

/** Someone who has already run, guessed or read about a puzzle doesn't need it explained again. */
export function needsBrief(p: PuzzleProgress | undefined): boolean {
  return !p?.briefed && !p?.startedAt && !p?.solvedAt;
}

export function loadProgress(): DailyProgress {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as { puzzles?: unknown };
    if (!raw.puzzles || typeof raw.puzzles !== 'object') return {};
    const clean: DailyProgress = {};
    for (const [id, value] of Object.entries(raw.puzzles as Record<string, Partial<PuzzleProgress> | null>)) {
      if (!value || typeof value !== 'object') continue;
      clean[id] = {
        ...value,
        tries: Array.isArray(value.tries) ? value.tries.filter((t) => typeof t === 'string') : [],
        hints: typeof value.hints === 'number' ? value.hints : 0,
      };
    }
    return clean;
  } catch {
    return {};
  }
}

/** Reads before writing, so a second tab's progress isn't overwritten. Returns the new state. */
export function updateProgress(id: number, change: (p: PuzzleProgress) => PuzzleProgress): DailyProgress {
  const all = loadProgress();
  const next = { ...all, [id]: change(all[id] ?? NO_PROGRESS) };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, puzzles: next }));
  } catch {
    /* private mode or full: progress lasts until the tab closes */
  }
  return next;
}

export function watchProgress(onChange: () => void): () => void {
  const listener = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY || e.key === null) onChange();
  };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}

export interface DailyStats {
  solved: number;
  streak: number;
  best: number;
}

/**
 * Streaks run over puzzles, not calendar days, so a day without a puzzle doesn't break one.
 * `released` is oldest first; its last row is the current daily, which can still be solved.
 */
export function dailyStats(released: PuzzleRow[], progress: DailyProgress): DailyStats {
  let solved = 0;
  let streak = 0;
  let best = 0;
  released.forEach((row, i) => {
    const p = progress[row.id];
    if (p?.solvedAt) solved++;
    if (p?.onDay) streak++;
    else if (i < released.length - 1) streak = 0;
    best = Math.max(best, streak);
  });
  return { solved, streak, best };
}

export function formatSolveTime(p: PuzzleProgress): string | null {
  if (!p.startedAt || !p.solvedAt) return null;
  const minutes = Math.floor((p.solvedAt - p.startedAt) / 60_000);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${Math.floor(minutes / 1440)} days`;
}

const count = (n: number, one: string) => `${n} ${n === 1 ? one : one === 'try' ? 'tries' : `${one}s`}`;

/** "3 tries · 1 hint · 14 min". The key that worked counts as a try. */
export function resultLine(p: PuzzleProgress): string {
  const tries = p.tries.length + (p.solvedAt ? 1 : 0);
  return [count(tries, 'try'), count(p.hints, 'hint'), formatSolveTime(p)].filter(Boolean).join(' · ');
}

/** What the share button copies. Says how it went, never how it works. */
export function shareText(row: PuzzleRow, p: PuzzleProgress, streak: number, origin: string): string {
  const misses = p.tries.length > 8 ? `🟥×${p.tries.length}` : '🟥'.repeat(p.tries.length);
  return [
    `JSDecloak #${row.id} · ${row.title} (${row.difficulty})`,
    `${misses}🟩${'💡'.repeat(p.hints)} ${resultLine(p)}`,
    ...(p.onDay && streak > 1 ? [`🔥 ${streak} in a row`] : []),
    `${origin}/#${row.id}`,
  ].join('\n');
}

/**
 * Whether to reopen the autosaved session or move on to what the page would open with: a puzzle's
 * id, an empty editor, or undefined when the puzzle list didn't load. Your own files always come
 * back, and so does a puzzle you've put renames or notes into and haven't solved.
 */
export function shouldKeepSession(
  session: Pick<ProjectFile, 'puzzleId' | 'renames' | 'annotations'>,
  next: number | 'empty' | undefined,
  progress: DailyProgress,
): boolean {
  if (session.puzzleId == null || next === undefined || session.puzzleId === next) return true;
  const hasWork = session.renames.length > 0 || session.annotations.length > 0;
  return hasWork && !progress[session.puzzleId]?.solvedAt;
}
