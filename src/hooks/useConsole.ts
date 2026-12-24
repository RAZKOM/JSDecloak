import { useCallback, useEffect, useRef, useState } from 'react';
import type { LogLevel } from '../types';
import { createConsoleSandbox, type About, type Answer, type ConsoleSandbox, type SandboxJob, type Suggestion } from '../utils/consoleSandbox';
import { createConsoleTryouts, type ConsoleTryouts, type PastRun } from '../utils/consoleTryouts';
import { completionTarget, prepareReplInput } from '../utils/replInput';

export interface ConsoleEntry {
  id: number;
  level: LogLevel | 'input' | 'note';
  text: string;
}

const MAX_ENTRIES = 2000;
const MAX_NAMES = 30;
/** Longer code than this isn't tried out while it's being typed. */
const MAX_PREDICTED = 2000;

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
  const [started, setStarted] = useState(0);
  const [finished, setFinished] = useState(0);
  /** Changes when a button took the cursor and the prompt should have it back. */
  const [focusKey, setFocusKey] = useState(0);
  const sandboxRef = useRef<ConsoleSandbox | null>(null);
  const tryoutsRef = useRef<ConsoleTryouts | null>(null);
  /** What has been run since the console was last empty. The copies that try things out run it again. */
  const pastRef = useRef<PastRun[]>([]);
  const unfinishedRef = useRef<Array<{ run: number; code: string }>>([]);
  /** What's typed and not sent yet. */
  const draftRef = useRef('');
  const lastIdRef = useRef(0);
  const lastRunRef = useRef(0);
  /** `at` is the line being shown, and one past the last means the unsent one in `draft`. */
  const historyRef = useRef({ lines: [] as string[], at: 0, draft: '' });

  useEffect(() => () => {
    sandboxRef.current?.dispose();
    sandboxRef.current = null;
    tryoutsRef.current?.dispose();
    tryoutsRef.current = null;
  }, []);

  const print = useCallback((level: ConsoleEntry['level'], text: string) => {
    const entry = { id: ++lastIdRef.current, level, text };
    setEntries((prev) => [...prev, entry].slice(-MAX_ENTRIES));
  }, []);

  const sandbox = useCallback(() => (
    sandboxRef.current ??= createConsoleSandbox(({ level, text, run, ms = 0 }) => {
      if (text !== null) print(level, text);
      if (run === undefined) return;
      setFinished((last) => Math.max(last, run));
      const [next] = unfinishedRef.current;
      if (next?.run === run) pastRef.current.push({ code: unfinishedRef.current.shift()!.code, ms });
    })
  ), [print]);

  const start = useCallback((job: SandboxJob, shownAs: string) => {
    print('input', shownAs);
    const run = ++lastRunRef.current;
    setStarted(run);
    unfinishedRef.current.push({ run, code: job.code });
    sandbox().run(run, job);
  }, [print, sandbox]);

  const remember = useCallback((source: string) => {
    const history = historyRef.current;
    if (history.lines.at(-1) !== source) history.lines.push(source);
    history.at = history.lines.length;
  }, []);

  /** Runs what's typed. False if it isn't finished, and Enter should add a line instead. */
  const submit = useCallback((typed: string): boolean => {
    const source = typed.trim();
    if (!source) return true;
    const input = prepareReplInput(source);
    if (input.unfinished) return false;
    remember(source);
    start(input, echo(source));
    return true;
  }, [remember, start]);

  /** Asks about code that's still being typed: the console itself, or copies of it if that takes running something. */
  const ask = useCallback(async (about: About, code: string, path: string[] | null): Promise<Answer | null> => {
    const found = path && await sandbox().look(about, path);
    if (path && !found?.hasToRun) return found;
    tryoutsRef.current ??= createConsoleTryouts();
    return tryoutsRef.current.ask(about, pastRef.current, code);
  }, [sandbox]);

  /** What this would give, or null if there's nothing worth showing. */
  const predict = useCallback(async (typed: string): Promise<string | null> => {
    const source = typed.trim();
    if (!source || source.length > MAX_PREDICTED) return null;
    const { code, hasValue, isBroken, path } = prepareReplInput(source);
    if (isBroken || !hasValue) return null;
    const text = (await ask('value', code, path))?.text;
    return text === undefined || text === source ? null : text;
  }, [ask]);

  /** What could be typed next, given everything in front of the cursor. */
  const suggest = useCallback(async (before: string): Promise<Suggestion[]> => {
    const target = completionTarget(before);
    return (target && await ask('members', target.code, target.path))?.members ?? [];
  }, [ask]);

  /** Earlier lines that start like this, latest first. */
  const similarLines = useCallback((typed: string): string[] => (
    [...new Set(historyRef.current.lines.toReversed())].filter((line) => line.startsWith(typed) && line !== typed).slice(0, 5)
  ), []);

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
  const recall = useCallback((step: -1 | 1, typed: string): string | null => {
    const history = historyRef.current;
    const at = history.at + step;
    if (at < 0 || at > history.lines.length) return null;
    if (history.at === history.lines.length) history.draft = typed;
    history.at = at;
    return history.lines[at] ?? history.draft;
  }, []);

  const stop = useCallback(() => {
    sandboxRef.current?.restart();
    pastRef.current = [];
    unfinishedRef.current = [];
    setFinished(lastRunRef.current);
    print('note', 'stopped · variables were cleared');
    setFocusKey((n) => n + 1);
  }, [print]);

  const clear = useCallback(() => {
    setEntries([]);
    setFocusKey((n) => n + 1);
  }, []);

  return {
    entries, draftRef, running: finished < started, focusKey,
    submit, predict, suggest, similarLines, runSelection, load, recall, stop, clear,
  };
}

export type ConsoleSession = ReturnType<typeof useConsole>;
