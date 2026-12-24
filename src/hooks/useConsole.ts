import { useCallback, useEffect, useRef, useState } from 'react';
import type { LogLevel } from '../types';
import { createConsoleSandbox, type ConsoleSandbox, type SandboxJob } from '../utils/consoleSandbox';
import { prepareReplInput } from '../utils/replInput';

export interface ConsoleEntry {
  id: number;
  level: LogLevel | 'input' | 'note';
  text: string;
}

const MAX_ENTRIES = 2000;
const MAX_NAMES = 30;

/** What was run, as it's shown above the answer. Long code only has to be recognisable. */
function echo(source: string): string {
  const head = source.split('\n', 12).join('\n').slice(0, 1000);
  return head.length < source.length ? `${head}\n… ${source.length} characters in all` : source;
}

function describeLoaded(names: string[]): string {
  if (names.length === 0) {
    return 'loaded · it declares nothing at the top level, so there is nothing to call from here · select the part you need in the output and right-click it';
  }
  const rest = names.length - MAX_NAMES;
  return `loaded · ready to use: ${names.slice(0, MAX_NAMES).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
}

/** The console tab's state. It lives outside the tab, so a look at the log or the AST doesn't lose anything. */
export function useConsole() {
  const [entries, setEntries] = useState<ConsoleEntry[]>([]);
  const [draft, setDraft] = useState('');
  const [started, setStarted] = useState(0);
  const [finished, setFinished] = useState(0);
  /** Changes when a button took the cursor and the prompt should have it back. */
  const [focusKey, setFocusKey] = useState(0);
  const sandboxRef = useRef<ConsoleSandbox | null>(null);
  const lastIdRef = useRef(0);
  const lastRunRef = useRef(0);
  /** `at` is the line being shown, and one past the last means the unsent one in `draft`. */
  const historyRef = useRef({ lines: [] as string[], at: 0, draft: '' });

  useEffect(() => () => {
    sandboxRef.current?.dispose();
    sandboxRef.current = null;
  }, []);

  const print = useCallback((level: ConsoleEntry['level'], text: string) => {
    const entry = { id: ++lastIdRef.current, level, text };
    setEntries((prev) => [...prev, entry].slice(-MAX_ENTRIES));
  }, []);

  const start = useCallback((job: SandboxJob, shownAs: string) => {
    print('input', shownAs);
    sandboxRef.current ??= createConsoleSandbox(({ level, text, run }) => {
      if (text !== null) print(level, text);
      if (run !== undefined) setFinished((last) => Math.max(last, run));
    });
    const run = ++lastRunRef.current;
    setStarted(run);
    sandboxRef.current.run(run, job);
  }, [print]);

  const remember = useCallback((source: string) => {
    const history = historyRef.current;
    if (history.lines.at(-1) !== source) history.lines.push(source);
    history.at = history.lines.length;
  }, []);

  /** Runs what's typed. False if it isn't finished, and Enter should add a line instead. */
  const submit = useCallback((): boolean => {
    const source = draft.trim();
    if (!source) return true;
    const input = prepareReplInput(source);
    if (input.unfinished) return false;
    remember(source);
    setDraft('');
    start(input, echo(source));
    return true;
  }, [draft, remember, start]);

  /** Runs a part of the output as if it was typed here. */
  const runSelection = useCallback((selection: string) => {
    const source = selection.trim();
    if (!source) return;
    remember(source);
    start(prepareReplInput(source), echo(source));
    setFocusKey((n) => n + 1);
  }, [remember, start]);

  /** Runs the whole output, so what it declares can be used by name. */
  const load = useCallback((output: string) => {
    const input = prepareReplInput(output);
    start({ ...input, answer: describeLoaded(input.names) }, `// the output, ${output.trimEnd().split('\n').length} lines`);
    setFocusKey((n) => n + 1);
  }, [start]);

  /** An earlier line (-1) or a later one (1), or null if there isn't one. */
  const recall = useCallback((step: -1 | 1): string | null => {
    const history = historyRef.current;
    const at = history.at + step;
    if (at < 0 || at > history.lines.length) return null;
    if (history.at === history.lines.length) history.draft = draft;
    history.at = at;
    return history.lines[at] ?? history.draft;
  }, [draft]);

  const stop = useCallback(() => {
    sandboxRef.current?.restart();
    setFinished(lastRunRef.current);
    print('note', 'stopped · variables were cleared');
    setFocusKey((n) => n + 1);
  }, [print]);

  const clear = useCallback(() => {
    setEntries([]);
    setFocusKey((n) => n + 1);
  }, []);

  return { entries, draft, running: finished < started, focusKey, setDraft, submit, runSelection, load, recall, stop, clear };
}

export type ConsoleSession = ReturnType<typeof useConsole>;
