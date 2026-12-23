import { useLayoutEffect, useRef, type RefObject } from 'react';
import { dayToDate, type Puzzle } from '../utils/dailyCatalog';
import type { DailyStats } from '../utils/dailyProgress';

interface Props {
  puzzle: Puzzle;
  isCurrent: boolean;
  stats: DailyStats;
  /** The strip above the editors. The brief shrinks into it, so you see where to look next. */
  stripRef: RefObject<HTMLElement | null>;
  /** Opened again from the strip, so it grows out of it first. */
  fromStrip: boolean;
  onClose: () => void;
  /** Null when JSDecloak is already set to be just the tool. */
  onUseOwnCode: (() => void) | null;
}

const MOVE_MS = 850;
/** How far through the move the frame, by then nearly home, fades and the strip takes over its glow. */
const HANDOVER = 0.7;
const LIT = 'color-mix(in srgb, var(--color-amber) 30%, var(--color-ink-1))';

const wantsStillness = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function boxOf(element: Element) {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` };
}

/** Moves the dialog's frame between its own place and the strip's. The text hides on the way and the frame lights up. */
async function morph(dialog: HTMLDialogElement, strip: HTMLElement, direction: 'grow' | 'shrink') {
  const own = boxOf(dialog);
  const there = boxOf(strip);
  // Hold the text at its own width, so it doesn't reflow while it fades.
  const body = dialog.firstElementChild as HTMLElement;
  body.style.width = own.width;
  dialog.classList.add('moving');
  const frames = [
    // Easing set here shapes the movement but leaves the fade below on plain time.
    { ...own, opacity: 1, backgroundColor: 'var(--color-ink-1)', easing: 'cubic-bezier(0.5, 0, 0.2, 1)' },
    { backgroundColor: LIT, offset: 0.35 },
    { opacity: 1, offset: HANDOVER },
    { ...there, opacity: 0, backgroundColor: LIT },
  ];
  const move = dialog.animate(frames, { duration: MOVE_MS, direction: direction === 'grow' ? 'reverse' : 'normal', fill: 'both' });
  await move.finished;
  if (direction === 'shrink') return;
  move.cancel();
  dialog.classList.remove('moving');
  body.style.width = '';
}

function glow(strip: HTMLElement) {
  strip.animate(
    [{ backgroundColor: LIT }, { backgroundColor: LIT, offset: 0.25 }, { backgroundColor: 'var(--color-ink-1)' }],
    { duration: 2_200, easing: 'ease-out' },
  );
}

function Step({ number, title, children }: { number: number; title: string; children: React.ReactNode }) {
  return (
    <li>
      <span className="daily-brief-number" aria-hidden>{number}</span>
      <div>
        <strong>{title}</strong> {children}
      </div>
    </li>
  );
}

/** What today's challenge is and what to do about it. Shown once per puzzle, and from the strip's "?". */
export function DailyBrief({ puzzle, isCurrent, stats, stripRef, fromStrip, onClose, onUseOwnCode }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closingRef = useRef(false);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    if (fromStrip && stripRef.current && !wantsStillness()) void morph(dialog, stripRef.current, 'grow').catch(() => undefined);
    return () => dialog.close();
  }, [fromStrip, stripRef]);

  async function close() {
    const dialog = dialogRef.current;
    if (!dialog || closingRef.current) return;
    closingRef.current = true;
    const strip = stripRef.current;
    if (strip) {
      const still = wantsStillness();
      window.setTimeout(() => glow(strip), still ? 0 : MOVE_MS * HANDOVER);
      dialog.classList.add('leaving');
      if (!still) await morph(dialog, strip, 'shrink').catch(() => undefined);
    }
    // Close first: closing hands focus back to where it was, and it belongs where the key goes.
    dialog.close();
    strip?.querySelector('input')?.focus({ preventScroll: true });
    onClose();
  }

  const date = dayToDate(puzzle.date).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  return (
    <dialog
      ref={dialogRef}
      className={`daily-brief ${fromStrip ? '' : 'arriving'}`}
      aria-labelledby="daily-brief-title"
      onCancel={(e) => {
        e.preventDefault();
        void close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) void close();
      }}
    >
      <div className="daily-brief-body">
        <div className="daily-brief-kicker">
          <span>
            <span className="txt-amber">{isCurrent ? 'Challenge of the day' : 'From the archive'}</span> · #{puzzle.id} · {date}
          </span>
          <span className={`chip daily-level ${puzzle.difficulty}`}>{puzzle.difficulty}</span>
        </div>
        <h2 id="daily-brief-title" className="daily-brief-title">{puzzle.title}</h2>
        <p className="daily-brief-blurb">{puzzle.blurb}</p>

        <p className="daily-brief-goal">The scrambled script behind this window accepts exactly one secret key. Find it.</p>

        <ol className="daily-brief-steps">
          <Step number={1} title="Clean up the code.">
            Press{' '}
            <span className="daily-brief-run" role="img" aria-label="the run button">
              <svg width="62%" height="62%" viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M8 5v14l11-7L8 5z" /></svg>
            </span>{' '}
            at the top. The mess on the left comes out readable on the right.
          </Step>
          <Step number={2} title="Work out the key.">
            Read how the code checks a key, then work backwards to the one it wants.
          </Step>
          <Step number={3} title="Enter it in the bar at the top.">
            The right one unlocks an explanation and the original source. If you get stuck, there are three hints.
          </Step>
        </ol>

        <div className="daily-brief-actions">
          <button type="button" className="btn btn-primary daily-brief-start" onClick={() => void close()}>
            {fromStrip ? 'got it' : 'start'}
          </button>
          {onUseOwnCode && (
            <button type="button" className="btn btn-ghost" onClick={onUseOwnCode} title="Puts puzzles away and opens with an empty editor from now on. Settings can bring them back.">
              use my own code instead
            </button>
          )}
          {stats.solved > 0 && (
            <span className="daily-brief-stats">
              {stats.solved} solved{stats.streak > 0 && <> · streak <span className="txt-amber">{stats.streak}</span></>}
            </span>
          )}
        </div>
      </div>
    </dialog>
  );
}
