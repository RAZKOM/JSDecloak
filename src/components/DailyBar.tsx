import { useState, type FormEvent, type Ref } from 'react';
import type { KeyResult } from '../hooks/useDaily';
import type { Puzzle } from '../utils/dailyCatalog';
import { resultLine, type PuzzleProgress } from '../utils/dailyProgress';
import { ShareButton } from './ShareButton';

interface Props {
  ref?: Ref<HTMLElement>;
  puzzle: Puzzle;
  progress: PuzzleProgress;
  isCurrent: boolean;
  shareText: string;
  onTry: (key: string) => Promise<KeyResult>;
  onHint: () => void;
  onExplain: () => void;
  onOpenPanel: () => void;
  onOpenCurrent: () => void;
  /** False when JSDecloak is set to be just the tool, and this puzzle was opened by hand. */
  puzzlesOn: boolean;
  onLeave: () => void;
}

/** The strip above the editors while a daily puzzle is on the bench. */
export function DailyBar({
  ref, puzzle, progress, isCurrent, shareText, onTry, onHint, onExplain, onOpenPanel, onOpenCurrent, puzzlesOn, onLeave,
}: Props) {
  const [guess, setGuess] = useState('');
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<{ text: string; count: number } | null>(null);
  const [hintsOpen, setHintsOpen] = useState(true);

  const solved = progress.solvedAt != null;
  const hintsLeft = puzzle.hints.length - progress.hints;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !guess.trim()) return;
    setBusy(true);
    try {
      const result = await onTry(guess);
      if (result !== 'solved') {
        const text = result === 'repeat' ? 'you tried that one already' : 'that key doesn’t open it';
        setReply((prev) => ({ text, count: (prev?.count ?? 0) + 1 }));
      }
    } catch (err) {
      setReply({ text: err instanceof Error ? err.message : String(err), count: 1 });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section ref={ref} className={`daily-bar ${solved ? 'solved' : ''}`} aria-label="Daily puzzle">
      <div className="daily-bar-row">
        <button type="button" className="daily-bar-title" onClick={onOpenPanel} title="All puzzles">
          <span className={solved ? 'txt-matrix' : 'txt-amber'}>{isCurrent ? 'daily' : 'archive'} #{puzzle.id}</span>
          <span className="daily-bar-name">{puzzle.title}</span>
        </button>
        <span className={`chip daily-level ${puzzle.difficulty}`}>{puzzle.difficulty}</span>

        {solved ? (
          <>
            <span className="daily-bar-blurb txt-bone-2" role="status">
              <span className="txt-matrix">✓ {progress.key}</span> · {resultLine(progress)}
            </span>
            <button type="button" className="btn" onClick={onOpenPanel}>write-up</button>
            <ShareButton text={shareText} />
          </>
        ) : (
          <>
            <span className="daily-bar-blurb txt-bone-3" title={puzzle.blurb}>{puzzle.blurb}</span>
            <button type="button" className="btn daily-explain" onClick={onExplain} title="What do I have to do?" aria-label="What do I have to do?">
              ?
            </button>
            <form className="daily-form" onSubmit={submit}>
              {reply && (
                <span key={reply.count} className="daily-reply txt-rust" role="status">
                  {reply.text}
                </span>
              )}
              <input
                type="text"
                value={guess}
                onChange={(e) => setGuess(e.target.value)}
                aria-label="The key this script accepts"
                placeholder="the key it accepts"
                maxLength={64}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="off"
              />
              <button type="submit" className="btn btn-primary" disabled={busy || !guess.trim()}>
                {busy ? 'trying…' : 'try key'}
              </button>
            </form>
            {hintsLeft > 0 ? (
              <button type="button" className="btn" onClick={() => { onHint(); setHintsOpen(true); }}>
                hint {progress.hints + 1}/{puzzle.hints.length}
              </button>
            ) : null}
          </>
        )}
        {progress.hints > 0 && !solved && (
          <button type="button" className="btn btn-ghost" aria-expanded={hintsOpen} onClick={() => setHintsOpen((v) => !v)}>
            {hintsOpen ? 'hide' : 'show'} hints
          </button>
        )}
        {!isCurrent && (
          <button type="button" className="btn btn-ghost" onClick={onOpenCurrent}>today’s →</button>
        )}
        <button
          type="button"
          className="btn btn-ghost"
          onClick={onLeave}
          title={puzzlesOn
            ? 'Put the puzzle away and open with an empty editor from now on. Settings can bring puzzles back.'
            : 'Put the puzzle away'}
        >
          {puzzlesOn ? 'use my own code' : 'close puzzle'}
        </button>
      </div>

      {progress.hints > 0 && hintsOpen && !solved && (
        <ol className="daily-hints">
          {puzzle.hints.slice(0, progress.hints).map((hint, i) => (
            <li key={i}>
              <span className="txt-amber">{i + 1}</span>
              <span>{hint}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
