import { useEffect, useLayoutEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import type { ConsoleSession } from '../hooks/useConsole';

/** A JavaScript prompt where lines build on each other, like in the browser's own console. */
export function ConsoleTab({ entries, draft, running, focusKey, setDraft, submit, recall, stop }: ConsoleSession) {
  const paneRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [entries, draft]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [focusKey]);

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    const input = e.currentTarget;
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      // Everywhere else Ctrl+Enter runs the pipeline.
      e.stopPropagation();
      if (submit()) e.preventDefault();
      return;
    }
    if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    const up = e.key === 'ArrowUp' && !input.value.slice(0, input.selectionStart).includes('\n');
    const down = e.key === 'ArrowDown' && !input.value.slice(input.selectionEnd).includes('\n');
    const text = up ? recall(-1) : down ? recall(1) : null;
    if (text === null) return;
    e.preventDefault();
    flushSync(() => setDraft(text));
    // Where the same key goes on to the next line, even if this one is several lines long.
    const caret = up ? text.split('\n', 1)[0].length : text.length;
    input.setSelectionRange(caret, caret);
  }

  const rows = useMemo(() => entries.map(({ id, level, text }) => (
    <div key={id} className={`log-row console-row ${level}`}>
      <span className="txt-amber select-none">{level === 'input' ? '›' : ''}</span>
      <span>{text}</span>
    </div>
  )), [entries]);

  return (
    <div
      ref={paneRef}
      className="min-h-0 flex-1 overflow-y-auto py-1"
      onClick={() => {
        // Unless that click was the end of selecting some output to copy.
        if (window.getSelection()?.isCollapsed) inputRef.current?.focus();
      }}
    >
      <div role="log" aria-label="Console output">{rows}</div>
      <div className="log-row console-row">
        <span className="txt-amber select-none">›</span>
        <div className="console-input" data-text={draft}>
          <textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={entries.length === 0 ? '// enter runs it · shift + enter adds a line · ↑ brings back earlier lines' : undefined}
            aria-label="Console input"
            rows={1}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
          />
        </div>
        {running && (
          <span className="console-running txt-bone-4">
            running…{' '}
            <button type="button" className="txt-amber" onClick={stop}>stop</button>
          </span>
        )}
      </div>
    </div>
  );
}
