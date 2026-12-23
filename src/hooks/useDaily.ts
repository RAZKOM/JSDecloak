import { useCallback, useEffect, useMemo, useState } from 'react';
import { dayKey, fetchCatalog, releasedBy, type Puzzle, type PuzzleRow } from '../utils/dailyCatalog';
import { dailyStats, loadProgress, updateProgress, watchProgress, type DailyProgress } from '../utils/dailyProgress';
import { openVault } from '../utils/dailyVault';

type CatalogState =
  | { status: 'loading' | 'failed'; rows: PuzzleRow[]; error?: string }
  | { status: 'ready'; rows: PuzzleRow[]; error?: undefined };

export type KeyResult = 'solved' | 'wrong' | 'repeat';

/** The puzzle list, which one is today's, and this browser's progress through them. */
export function useDaily() {
  const [catalog, setCatalog] = useState<CatalogState>({ status: 'loading', rows: [] });
  const [progress, setProgress] = useState<DailyProgress>(loadProgress);
  const [today, setToday] = useState(() => dayKey());

  // A tab left open overnight should notice midnight.
  useEffect(() => {
    const tick = () => setToday(dayKey());
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchCatalog().then(
      (rows) => {
        if (!cancelled) setCatalog({ status: 'ready', rows });
      },
      (e: unknown) => {
        if (cancelled) return;
        const error = e instanceof Error ? e.message : String(e);
        setCatalog((prev) => (prev.status === 'ready' ? prev : { status: 'failed', rows: [], error }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [today]);

  useEffect(() => watchProgress(() => setProgress(loadProgress())), []);

  const released = useMemo(() => releasedBy(catalog.rows, today), [catalog.rows, today]);
  const current = released.at(-1);
  const stats = useMemo(() => dailyStats(released, progress), [released, progress]);

  const begin = useCallback((id: number) => {
    setProgress(updateProgress(id, (p) => (p.startedAt ? p : { ...p, startedAt: Date.now() })));
  }, []);

  const markBriefed = useCallback((id: number) => {
    setProgress(updateProgress(id, (p) => ({ ...p, briefed: true })));
  }, []);

  const revealHint = useCallback((puzzle: Puzzle) => {
    setProgress(updateProgress(puzzle.id, (p) => ({
      ...p,
      startedAt: p.startedAt ?? Date.now(),
      hints: Math.min(p.hints + 1, puzzle.hints.length),
    })));
  }, []);

  const currentId = current?.id;
  const tryKey = useCallback(async (puzzle: Puzzle, guess: string): Promise<KeyResult> => {
    const contents = await openVault(puzzle.vault, guess);
    let result: KeyResult = contents ? 'solved' : 'wrong';
    setProgress(updateProgress(puzzle.id, (p) => {
      const now = Date.now();
      const started = { ...p, startedAt: p.startedAt ?? now };
      if (contents) return p.solvedAt ? p : { ...started, solvedAt: now, key: contents.key, onDay: puzzle.id === currentId };
      const text = guess.trim();
      if (p.tries.includes(text)) {
        result = 'repeat';
        return p;
      }
      return { ...started, tries: [...p.tries, text] };
    }));
    return result;
  }, [currentId]);

  return {
    status: catalog.status,
    error: catalog.error,
    released,
    current,
    progress,
    stats,
    begin,
    markBriefed,
    revealHint,
    tryKey,
  };
}
