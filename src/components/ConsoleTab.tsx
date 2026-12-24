import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ConsoleSession } from '../hooks/useConsole';
import { ConsolePrompt, type PromptHandle } from './ConsolePrompt';

/** A JavaScript prompt where lines build on each other, like in the browser's own console. */
export function ConsoleTab(session: ConsoleSession) {
  const { entries, running, focusKey, stop } = session;
  const paneRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<PromptHandle>(null);
  const [prediction, setPrediction] = useState<string | null>(null);

  const showEnd = useCallback(() => {
    const pane = paneRef.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, []);
  useLayoutEffect(showEnd, [entries, showEnd]);

  useEffect(() => {
    promptRef.current?.focus();
  }, [focusKey]);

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
        if (window.getSelection()?.isCollapsed) promptRef.current?.focus();
      }}
    >
      <div role="log" aria-label="Console output">{rows}</div>
      <div className="log-row console-row">
        <span className="txt-amber select-none">›</span>
        <ConsolePrompt ref={promptRef} session={session} onPredict={setPrediction} onChange={showEnd} />
        {running && (
          <span className="console-running txt-bone-4">
            running…{' '}
            <button type="button" className="txt-amber" onClick={stop}>stop</button>
          </span>
        )}
      </div>
      <div className="log-row console-row console-prediction" title={prediction ? 'What this would give. It hasn’t been run yet.' : undefined}>
        <span className="select-none">{prediction === null ? '' : '‹'}</span>
        <span>{prediction}</span>
      </div>
    </div>
  );
}
