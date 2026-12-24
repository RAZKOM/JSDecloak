import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Monaco } from '@monaco-editor/react';
import type { editor } from 'monaco-editor';
import { KeyCode, KeyMod, Range } from 'monaco-editor';
import { Toolbar } from './components/Toolbar';
import { CodeEditor } from './components/CodeEditor';
import { Splitter } from './components/Splitter';
import { PipelinePanel } from './components/PipelinePanel';
import { BottomDrawer } from './components/BottomDrawer';
import type { DrawerHandle } from './components/DrawerLog';
import { RenameQueue } from './components/RenameQueue';
import { StringsPanel } from './components/StringsPanel';
import { AnnotationsPanel } from './components/AnnotationsPanel';
import { DiffPane } from './components/DiffPane';
import { DailyBar } from './components/DailyBar';
import { DailyBrief } from './components/DailyBrief';
import { DailyPanel } from './components/DailyPanel';
import { usePipeline, type RenameBatchOp } from './hooks/usePipeline';
import { useAutosave } from './hooks/useAutosave';
import { useDaily } from './hooks/useDaily';
import {
  disposeOutputRenameProvider,
  registerOutputRenameProvider,
  type OutputRenameBridge,
} from './monaco/jsdecloakOutputMonaco';
import {
  disposeJsFormatProvider,
  registerJsFormatProvider,
  type FormatBridge,
} from './monaco/jsdecloakFormatProvider';
import type { Annotation, OutputRevealRequest, PipelineConfig, LogEntry, ParseSummary, ProjectFile, RenameOp, SymbolInfo } from './types';
import type { OutputBindingNotesBridgeRef } from './monaco/outputBindingNoteAction';
import { migrateAnnotationOnRename } from './utils/annotations';
import { type RenameMapEntry } from './utils/rename';
import { buildProjectFile, isProjectFile, normalizeProject } from './utils/projectFile';
import { clearSession, loadSession, saveSession, shelfKey, within } from './utils/sessionStore';
import { fetchPuzzle, holdsPuzzle, puzzleFileName, type Puzzle } from './utils/dailyCatalog';
import { loadProgress, NO_PROGRESS, needsBrief, shareText, shouldKeepSession } from './utils/dailyProgress';
import { isSameScript } from './utils/sameScript';
import { isFirstVisit, loadAppSettings, persistAppSettings, type AppSettings } from './utils/appSettings';
import { monacoThemeIdForAppTheme } from './monaco/jsdecloakMonacoThemes';
import SAMPLE_OBFUSCATED from './defaultSampleInput.js?raw';

function resetEditorViewportToStart(ed: editor.IStandaloneCodeEditor | null) {
  if (!ed || !ed.getModel()) return;
  ed.setSelection(new Range(1, 1, 1, 1));
  ed.setScrollTop(0);
  ed.setScrollLeft(0);
  ed.revealLineNearTop(1);
}

const SAMPLE_FILE_NAME = 'sample.obfuscated.js';

/**
 * Finds the puzzle in a session that doesn't name one: the built-in sample is puzzle #0, and a
 * puzzle restored while its file couldn't load is saved without its id.
 */
function withPuzzleId(proj: ProjectFile): ProjectFile {
  if (proj.puzzleId != null) return proj;
  if (proj.fileName === SAMPLE_FILE_NAME && proj.input.includes('_0x20baa8')) return { ...proj, puzzleId: 0 };
  const match = /^daily-(\d+)\.js$/.exec(proj.fileName ?? '');
  return match ? { ...proj, puzzleId: Number(match[1]) } : proj;
}

/** How long to wait for browser storage before going on without it. */
const STORAGE_PATIENCE_MS = 5_000;

/** What was on the bench last time, and which puzzle that is, if it is one. */
async function identifySession(raw: unknown): Promise<{ saved: ProjectFile | null; savedPuzzle: Puzzle | null }> {
  if (!isProjectFile(raw) || raw.input.trim() === '') return { saved: null, savedPuzzle: null };
  const saved = withPuzzleId(normalizeProject(raw));
  const savedPuzzle = saved.puzzleId != null ? await fetchPuzzle(saved.puzzleId).catch(() => null) : null;
  if (savedPuzzle && !holdsPuzzle(saved.input, savedPuzzle)) return { saved: { ...saved, puzzleId: null }, savedPuzzle: null };
  return { saved, savedPuzzle };
}

const PUZZLE_LINK = /^#(\d{1,6})$/;

/** `#12` in the address opens puzzle 12. Used once, so a reload goes back to normal. */
function takeLinkedPuzzleId(): number | null {
  const match = PUZZLE_LINK.exec(location.hash);
  if (!match) return null;
  history.replaceState(null, '', location.pathname + location.search);
  return Number(match[1]);
}

/** A step in the output's undo history that made one rename, or a batch of them. */
type OutputRenameUndoFrame = {
  before: string;
  after: string;
  ops: RenameOp[];
  active: boolean;
};

/** On Windows the editor has its own line endings, and the worker's code doesn't. */
const plainLines = (text: string) => text.replaceAll('\r\n', '\n');

/** Captured once at module load so the first log line has a stable timestamp without calling Date.now during render. */
const INITIAL_LOG_TS = Date.now();

const DEFAULT_CONFIG: PipelineConfig = {
  steps: [
    { id: 'format', enabled: true, label: 'Formatter / Beautifier', description: 'unminify with js-beautify · non-destructive · runs first' },
    { id: 'deobfuscate', enabled: true, label: 'Deobfuscation', description: 'apply selected engine · Webcrack may run the script’s own decoder in a sandbox (see below)' },
    { id: 'parse', enabled: true, label: 'AST parse + index', description: 'build symbol table · count refs · flag suspicious' },
  ],
  engine: 'webcrack',
  printWidth: 100,
  indentSize: 2,
  parseJsx: false,
  parseTypescript: false,
  includeAstTree: true,
  wakaruAggressive: false,
};

export default function App() {
  // Empty until the saved session or today's puzzle has loaded; the built-in sample is the fallback.
  const [input, setInput] = useState<string>('');
  const [output, setOutput] = useState<string>('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [config, setConfig] = useState<PipelineConfig>(DEFAULT_CONFIG);
  const [log, setLog] = useState<LogEntry[]>([
    { ts: INITIAL_LOG_TS, level: 'info', source: 'init', message: 'workbench ready · load .js input or paste in the editor · run pipeline to begin' },
  ]);
  const [summary, setSummary] = useState<ParseSummary | null>(null);
  const [renameOps, setRenameOps] = useState<RenameOp[]>([]);
  const [showPipeline, setShowPipeline] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [showStrings, setShowStrings] = useState(false);
  const [showAnnotations, setShowAnnotations] = useState(false);
  const [showDaily, setShowDaily] = useState(false);
  /** The puzzle's explanation: shown on arrival, or opened again from the strip. */
  const [brief, setBrief] = useState<'arrival' | 'strip' | null>(null);
  const dailyStripRef = useRef<HTMLElement>(null);
  const [openedPuzzle, setOpenedPuzzle] = useState<Puzzle | null>(null);
  const [shelvedFile, setShelvedFile] = useState<string | null>(null);
  const [obfHighlight, setObfHighlight] = useState(true);
  const [dragOver, setDragOver] = useState<'left' | 'right' | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [annotationsPrefocus, setAnnotationsPrefocus] = useState<SymbolInfo | null>(null);
  const [rightPaneMode, setRightPaneMode] = useState<'output' | 'diff'>('output');
  const [settings, setSettings] = useState<AppSettings>(() => loadAppSettings());
  useEffect(() => {
    persistAppSettings(settings);
  }, [settings]);

  useEffect(() => {
    if (settings.theme === 'default') {
      document.documentElement.removeAttribute('data-app-theme');
    } else {
      document.documentElement.dataset.appTheme = settings.theme;
    }
  }, [settings.theme]);

  const [firstVisit] = useState(isFirstVisit);
  /** The page has opened with something. */
  const [started, setStarted] = useState(false);
  /** Storage has answered, so autosave can't write over a session that was only slow to load. */
  const [hydrated, setHydrated] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const renameMapInputRef = useRef<HTMLInputElement>(null);
  const drawerRef = useRef<DrawerHandle>(null);
  const outputEditorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const inputEditorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const outputTextRef = useRef(output);
  const inputTextRef = useRef(input);
  /** Goes up whenever something else is headed for the bench, so slower work can tell it's out of date. */
  const benchEpochRef = useRef(0);
  const summaryRefreshTimerRef = useRef<number | null>(null);
  const summaryRefreshEpochRef = useRef(0);
  const outputRenameUndoFramesRef = useRef<OutputRenameUndoFrame[]>([]);
  /** The input as it was last run. The renames in the list are about this code. */
  const ranInputRef = useRef<string | null>(null);
  const runRef = useRef<() => void>(() => {});
  const renameUndoUiRef = useRef<{
    appendLog: (entries: LogEntry[]) => void;
    scheduleSummaryRefresh: (code: string) => void;
  }>({
    appendLog: () => {},
    scheduleSummaryRefresh: () => {},
  });
  const renameBridgeRef = useRef<OutputRenameBridge>({
    appendLog: () => {},
    setRenameOps: () => {},
  });
  const formatBridgeRef = useRef<FormatBridge>({
    getFormatOptions: () => ({ indentSize: 2, printWidth: 100 }),
  });
  const { run, renameBusy, execute, renameBatch, stop } = usePipeline();
  const daily = useDaily();
  const { begin: beginPuzzle, markBriefed } = daily;
  // Null again as soon as other code is pasted over the puzzle, and back if that is undone.
  const puzzle = useMemo(
    () => (openedPuzzle && holdsPuzzle(input, openedPuzzle) ? openedPuzzle : null),
    [openedPuzzle, input],
  );
  const holdsOwnFile = !puzzle && input.trim() !== '' && input !== SAMPLE_OBFUSCATED;
  const benchFileName = openedPuzzle && !puzzle && fileName === puzzleFileName(openedPuzzle.id) ? null : fileName;

  const appendLog = useCallback((entries: LogEntry[]) => {
    setLog((prev) => [...prev, ...entries].slice(-2000));
  }, []);

  const clearOutputRenameUndoFrames = useCallback(() => {
    outputRenameUndoFramesRef.current = [];
  }, []);

  const recordOutputRenames = useCallback((before: string, after: string, ops: RenameOp[]) => {
    outputRenameUndoFramesRef.current.push({ before: plainLines(before), after: plainLines(after), ops, active: true });
  }, []);

  const outputBindingNotesBridgeRef = useRef<OutputBindingNotesBridgeRef>({
    getSymbols: () => [],
    getIndexedParseLength: () => null,
    refreshIndexedSymbols: async () => null,
    onOpenBindingNotes: () => {},
    onUnresolvedBinding: () => {},
  });
  const getOutputBindingNotesBridge = useCallback(() => outputBindingNotesBridgeRef.current, []);
  const clearAnnotationsPrefocus = useCallback(() => setAnnotationsPrefocus(null), []);

  const scheduleSummaryRefresh = useCallback((code: string) => {
    if (summaryRefreshTimerRef.current != null) {
      window.clearTimeout(summaryRefreshTimerRef.current);
    }
    summaryRefreshTimerRef.current = window.setTimeout(() => {
      summaryRefreshTimerRef.current = null;
      const epoch = ++summaryRefreshEpochRef.current;
      renameBatch(code, [], config).then((result) => {
        if (epoch !== summaryRefreshEpochRef.current) return;
        if (result.summary) setSummary(result.summary);
      });
    }, 200);
  }, [renameBatch, config]);

  useEffect(() => {
    renameUndoUiRef.current.appendLog = appendLog;
    renameUndoUiRef.current.scheduleSummaryRefresh = scheduleSummaryRefresh;
  }, [appendLog, scheduleSummaryRefresh]);

  useEffect(() => {
    renameBridgeRef.current.appendLog = appendLog;
    renameBridgeRef.current.setRenameOps = setRenameOps;
    renameBridgeRef.current.recordOutputRenameFrame = ({ before, after, ops }) => recordOutputRenames(before, after, ops);
    renameBridgeRef.current.onRenamed = ({ from, to, scopePath, codeAfterRename }) => {
      setAnnotations((prev) => migrateAnnotationOnRename(prev, from, to, scopePath));
      scheduleSummaryRefresh(codeAfterRename);
    };
    formatBridgeRef.current.getFormatOptions = () => ({
      indentSize: config.indentSize,
      printWidth: config.printWidth,
    });
  }, [appendLog, config.indentSize, config.printWidth, recordOutputRenames, scheduleSummaryRefresh]);

  useEffect(() => {
    const bridge = outputBindingNotesBridgeRef.current;
    bridge.getSymbols = () => summary?.symbols ?? [];
    bridge.getIndexedParseLength = () => summary?.parseSourceLength ?? null;
    bridge.refreshIndexedSymbols = async () => {
      const code = outputEditorRef.current?.getModel()?.getValue() ?? outputTextRef.current ?? '';
      const result = await renameBatch(code, [], config);
      if (result.summary) {
        setSummary(result.summary);
        const parseSourceLength = result.summary.parseSourceLength ?? code.length;
        return {
          symbols: result.summary.symbols ?? [],
          parseSourceLength,
        };
      }
      if (result.log.length > 0) {
        appendLog(result.log);
      }
      return null;
    };
    bridge.onOpenBindingNotes = (sym) => {
      setAnnotationsPrefocus(sym);
      setShowAnnotations(true);
    };
    bridge.onUnresolvedBinding = (hint) => {
      appendLog([{ ts: Date.now(), level: 'warn', source: 'notes', message: hint }]);
    };
  }, [summary, renameBatch, config, appendLog]);

  useEffect(() => {
    outputTextRef.current = output;
  }, [output]);

  useEffect(() => {
    inputTextRef.current = input;
  }, [input]);

  /** Replaces everything on the bench. */
  const showProject = useCallback((proj: ProjectFile, nextPuzzle: Puzzle | null) => {
    benchEpochRef.current++;
    clearOutputRenameUndoFrames();
    ranInputRef.current = proj.output ? proj.input : null;
    setInput(proj.input);
    setOutput(proj.output);
    setFileName(proj.fileName);
    setConfig(proj.config);
    setRenameOps(proj.renames);
    setAnnotations(proj.annotations);
    setSummary(null);
    setOpenedPuzzle(nextPuzzle);
    // setValue also clears each editor's undo history, so undo can't bring the last file back in here.
    inputEditorRef.current?.getModel()?.setValue(proj.input);
    outputEditorRef.current?.getModel()?.setValue(proj.output);
    const epoch = ++summaryRefreshEpochRef.current;
    if (!proj.output) return;
    renameBatch(proj.output, [], proj.config).then((parseOnly) => {
      if (epoch === summaryRefreshEpochRef.current && parseOnly.summary) setSummary(parseOnly.summary);
    });
  }, [clearOutputRenameUndoFrames, renameBatch]);

  /** Explains the puzzle on the bench, the first time it's there. */
  const briefIfNew = useCallback((id: number) => {
    if (needsBrief(loadProgress()[id])) setBrief('arrival');
  }, []);

  /**
   * Opens a puzzle where you left it, or untouched with `fresh`. False if it couldn't be loaded.
   * If something else reaches the bench first, that stays; `onlyIfEmpty` includes typed or pasted code.
   */
  const openPuzzle = useCallback(async (id: number, { fresh = false, onlyIfEmpty = false } = {}): Promise<boolean> => {
    const epoch = ++benchEpochRef.current;
    let next: Puzzle;
    try {
      next = await fetchPuzzle(id);
    } catch (e) {
      appendLog([{ ts: Date.now(), level: 'err', source: 'daily', message: `couldn't load puzzle #${id}: ${e instanceof Error ? e.message : e}` }]);
      return false;
    }
    const saved = !fresh && loadAppSettings().autosaveEnabled
      ? await within(STORAGE_PATIENCE_MS, loadSession<ProjectFile>(shelfKey(id))).catch(() => null)
      : null;
    if (epoch !== benchEpochRef.current || (onlyIfEmpty && inputTextRef.current !== '')) return true;
    const proj = saved && isProjectFile(saved)
      ? normalizeProject(saved)
      : buildProjectFile({ fileName: puzzleFileName(id), input: next.code, output: '', config, renames: [], annotations: [], puzzleId: id });
    showProject({ ...proj, config }, next);
    briefIfNew(id);
    appendLog([{
      ts: Date.now(),
      level: 'info',
      source: 'daily',
      message: `#${id} ${next.title} · this script accepts exactly one key · clean it up, work out the key, and enter it above`,
    }]);
    return true;
  }, [appendLog, briefIfNew, config, showProject]);

  const showEmpty = useCallback(() => {
    showProject(buildProjectFile({ fileName: null, input: '', output: '', config, renames: [], annotations: [] }), null);
  }, [config, showProject]);

  const showSample = useCallback(() => {
    showProject(
      buildProjectFile({ fileName: SAMPLE_FILE_NAME, input: SAMPLE_OBFUSCATED, output: '', config: DEFAULT_CONFIG, renames: [], annotations: [] }),
      null,
    );
  }, [showProject]);

  // As a plain tool there's no reason to wait for the puzzle list, unless a link asks for a puzzle.
  const readyToStart = daily.status !== 'loading' || !(settings.openWithPuzzle || PUZZLE_LINK.test(location.hash));

  // Decides what the page opens with.
  useEffect(() => {
    if (started || !readyToStart) return;
    let cancelled = false;

    const shelve = async (session: ProjectFile) => {
      await saveSession(session, shelfKey(session.puzzleId));
      if (session.puzzleId == null) setShelvedFile(session.fileName ?? 'pasted code');
    };

    /** False if this run was cancelled before it changed anything. */
    const start = async (): Promise<boolean> => {
      const reading: Promise<[ProjectFile | null, ProjectFile | null]> = settings.autosaveEnabled
        ? Promise.all([loadSession<ProjectFile>(), loadSession<ProjectFile>(shelfKey(null))])
        : Promise.resolve([null, null]);
      // A first visit has nothing saved, so there's nothing to wait for.
      const stored = await within(firstVisit ? 0 : STORAGE_PATIENCE_MS, reading).catch(() => null);
      const { saved, savedPuzzle } = await identifySession(stored?.[0]);
      if (cancelled) return false;
      if (stored?.[1]) setShelvedFile(stored[1].fileName ?? 'pasted code');
      if (daily.error) {
        appendLog([{ ts: Date.now(), level: 'warn', source: 'daily', message: `puzzles unavailable: ${daily.error}` }]);
      }

      const linked = takeLinkedPuzzleId();
      const linkedId = daily.released.some((row) => row.id === linked) ? linked : null;
      if (linked !== null && linkedId === null) {
        appendLog([{ ts: Date.now(), level: 'warn', source: 'daily', message: `there is no puzzle #${linked} yet` }]);
      }

      // Someone who pasted or dropped a file while this was loading has already decided.
      const benchTaken = inputTextRef.current !== '';
      const next = settings.openWithPuzzle ? daily.current?.id : 'empty';
      if (saved && !benchTaken && linkedId === null && shouldKeepSession(saved, next, daily.progress)) {
        showProject(saved, savedPuzzle);
        if (savedPuzzle) briefIfNew(savedPuzzle.id);
        appendLog([{
          ts: Date.now(),
          level: 'ok',
          source: 'session',
          message: `restored autosaved session · ${saved.input.length} chars in · ${saved.renames.length} renames · ${saved.annotations.length} notes`,
        }]);
      } else {
        if (saved) await shelve(saved);
        const id = linkedId ?? next;
        if (!benchTaken && id !== 'empty') {
          const opened = id !== undefined && (await openPuzzle(id, { onlyIfEmpty: true, fresh: !stored }));
          if (!opened) showSample();
        }
      }
      setStarted(true);

      if (stored) return true;
      const [late, lateFile] = await reading;
      if (lateFile) setShelvedFile(lateFile.fileName ?? 'pasted code');
      const { saved: found } = await identifySession(late);
      if (!found) return true;
      await shelve(found);
      appendLog([{ ts: Date.now(), level: 'warn', source: 'session', message: 'your last session was slow to load, so it was set aside · Daily has a way back to it' }]);
      return true;
    };

    void start()
      .catch((e: unknown) => {
        appendLog([{ ts: Date.now(), level: 'warn', source: 'session', message: `couldn't restore: ${e instanceof Error ? e.message : e}` }]);
        if (inputTextRef.current === '') showSample();
        return true;
      })
      .then((ran) => {
        if (!ran) return;
        setStarted(true);
        setHydrated(true);
      });
    return () => { cancelled = true; };
    // Runs once per page load; `daily` and `settings` are read as they were at the start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyToStart, started]);

  const sessionPayload = useMemo(
    () => buildProjectFile({
      fileName: benchFileName, input, output, config, renames: renameOps, annotations, puzzleId: puzzle?.id,
    }),
    [benchFileName, input, output, config, renameOps, annotations, puzzle],
  );
  useAutosave(sessionPayload, {
    enabled: hydrated && settings.autosaveEnabled,
    delayMs: 800,
    onError: (e) => appendLog([{ ts: Date.now(), level: 'warn', source: 'session', message: `autosave failed: ${e instanceof Error ? e.message : e}` }]),
  });

  const revealInOutput = useCallback((req: OutputRevealRequest) => {
    const ed = outputEditorRef.current;
    const model = ed?.getModel();
    if (!ed || !model || req.parseSourceLength < 1) return;

    if (model.getValueLength() !== req.parseSourceLength) {
      const snap = outputTextRef.current;
      if (snap.length !== req.parseSourceLength) return;
      model.setValue(snap);
    }

    let range: Range | null = null;
    if (
      req.rangeStartLineNumber != null &&
      req.rangeStartColumn != null &&
      req.rangeEndLineNumber != null &&
      req.rangeEndColumn != null
    ) {
      range = new Range(
        req.rangeStartLineNumber,
        req.rangeStartColumn,
        req.rangeEndLineNumber,
        req.rangeEndColumn,
      );
    } else if (req.startOffset != null && req.endOffset != null && req.endOffset > req.startOffset) {
      const max = model.getValueLength();
      const s = Math.max(0, Math.min(req.startOffset, max));
      const e = Math.max(s, Math.min(req.endOffset, max));
      const p0 = model.getPositionAt(s);
      const p1 = model.getPositionAt(e);
      range = new Range(p0.lineNumber, p0.column, p1.lineNumber, p1.column);
    }
    if (!range) return;

    ed.setSelection(range);
    ed.revealRangeInCenter(range);
    ed.focus();
  }, []);

  const outputNoteGutterMarks = useMemo(() => {
    const symbols = summary?.symbols;
    if (!symbols?.length || annotations.length === 0) return [];
    const byLine = new Map<number, string[]>();
    for (const ann of annotations) {
      const sym = symbols.find((s) => s.name === ann.name && s.scopePath === ann.scopePath);
      const line = sym?.rangeStartLineNumber ?? sym?.definitionLine;
      if (line == null || line < 1) continue;

      const scopeShort =
        ann.scopePath.length > 96 ? `${ann.scopePath.slice(0, 96)}…` : ann.scopePath;
      const bits: string[] = [`**${ann.name}** · \`${scopeShort}\``];
      if (ann.tag?.trim()) bits.push(`Tag: **${ann.tag.trim()}**`);
      if (ann.note.trim()) bits.push(ann.note.trim());
      const hover = bits.join('\n\n');

      const arr = byLine.get(line) ?? [];
      arr.push(hover);
      byLine.set(line, arr);
    }

    const out: { lineNumber: number; hoverMarkdown: string }[] = [];
    for (const [line, hovers] of [...byLine.entries()].sort((a, b) => a[0] - b[0])) {
      out.push({
        lineNumber: line,
        hoverMarkdown: hovers.length > 1 ? hovers.join('\n\n---\n\n') : hovers[0]!,
      });
    }
    return out;
  }, [summary?.symbols, annotations]);

  /** In an editor Ctrl+Enter means "insert line below", and the window never gets to hear it. */
  const addRunShortcut = useCallback((ed: editor.IStandaloneCodeEditor) => {
    ed.addAction({
      id: 'jsdecloak.run',
      label: 'Run pipeline',
      keybindings: [KeyMod.CtrlCmd | KeyCode.Enter],
      run: () => runRef.current(),
    });
  }, []);

  const onInputEditorMount = useCallback((ed: editor.IStandaloneCodeEditor) => {
    inputEditorRef.current = ed;
    addRunShortcut(ed);
    ed.onDidDispose(() => {
      if (inputEditorRef.current === ed) inputEditorRef.current = null;
    });
  }, [addRunShortcut]);

  const onOutputEditorMount = useCallback((ed: editor.IStandaloneCodeEditor) => {
    outputEditorRef.current = ed;
    addRunShortcut(ed);
    const model = ed.getModel();
    if (!model) return;

    const disposable = model.onDidChangeContent((e) => {
      if (!e.isUndoing && !e.isRedoing) return;
      const value = model.getValue();
      const text = plainLines(value);
      const undoing = e.isUndoing;
      const frame = outputRenameUndoFramesRef.current.findLast(
        (f) => f.active === undoing && (undoing ? f.before : f.after) === text,
      );
      if (!frame) return;
      frame.active = !undoing;
      const { ops } = frame;
      const affected = new Set(ops);
      setRenameOps((prev) => [...prev.filter((op) => !affected.has(op)), ...(undoing ? [] : ops)]);
      setAnnotations((prev) => (undoing ? ops.toReversed() : ops).reduce(
        (notes, { from, to, scopePath }) => (undoing
          ? migrateAnnotationOnRename(notes, to, from, scopePath)
          : migrateAnnotationOnRename(notes, from, to, scopePath)),
        prev,
      ));
      const [{ from, to }] = ops;
      const what = ops.length > 1 ? `${ops.length} renames` : undoing ? `"${to}" → "${from}"` : `"${from}" → "${to}"`;
      const ui = renameUndoUiRef.current;
      ui.appendLog([{ ts: Date.now(), level: 'info', source: 'rename', message: `${undoing ? 'undo' : 'redo'} · synced rename map · ${what}` }]);
      ui.scheduleSummaryRefresh(value);
    });

    ed.addAction({
      id: 'jsdecloak.output.runInConsole',
      label: 'Run selection in console',
      precondition: 'editorHasSelection',
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 11,
      run: () => {
        const parts = (ed.getSelections() ?? []).map((range) => model.getValueInRange(range));
        drawerRef.current?.runInConsole(parts.join('\n'));
      },
    });

    ed.onDidDispose(() => {
      disposable.dispose();
      if (outputEditorRef.current === ed) outputEditorRef.current = null;
    });
  }, [addRunShortcut]);

  const onInputMonacoBeforeMount = useCallback((monaco: Monaco) => {
    registerOutputRenameProvider(monaco, () => renameBridgeRef.current);
    registerJsFormatProvider(monaco, () => formatBridgeRef.current);
  }, []);

  useEffect(() => () => {
    disposeOutputRenameProvider();
    disposeJsFormatProvider();
  }, []);

  const onRun = useCallback(async () => {
    if (run.running) return;
    if (puzzle) beginPuzzle(puzzle.id);
    const epoch = benchEpochRef.current;
    appendLog([{ ts: Date.now(), level: 'info', source: 'ui', message: `> run · ${config.engine} · ${config.steps.filter(s => s.enabled).map(s => s.id).join(' → ')}` }]);
    const isNewCode = ranInputRef.current !== null && !isSameScript(ranInputRef.current, input);
    const result = await execute(input, config, isNewCode ? [] : renameOps);
    if (epoch !== benchEpochRef.current) return;
    if (!result) {
      appendLog([{ ts: Date.now(), level: 'warn', source: 'pipeline', message: 'stopped · the output is what it was before' }]);
      return;
    }
    appendLog(result.log);
    if (result.failed) return;
    if (isNewCode && renameOps.length > 0) {
      setRenameOps([]);
      clearOutputRenameUndoFrames();
      appendLog([{ ts: Date.now(), level: 'info', source: 'rename', message: `this is different code, so its rename list starts empty · ${renameOps.length} from the last code were dropped` }]);
    }
    setOutput(result.output);
    const formattedIn = result.formattedInput;
    if (formattedIn != null) setInput(formattedIn);
    ranInputRef.current = formattedIn ?? input;
    setSummary(result.summary);
    const didFormatInput = formattedIn != null;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        resetEditorViewportToStart(outputEditorRef.current);
        if (didFormatInput) resetEditorViewportToStart(inputEditorRef.current);
      });
    });
  }, [run.running, input, config, renameOps, execute, appendLog, clearOutputRenameUndoFrames, puzzle, beginPuzzle]);

  useEffect(() => {
    runRef.current = () => void onRun();
  }, [onRun]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        onRun();
      } else if (e.key === 'Escape') {
        setShowPipeline(false);
        setShowQueue(false);
        setShowStrings(false);
        setShowAnnotations(false);
        setShowDaily(false);
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'P' || e.key === 'p')) {
        e.preventDefault();
        setShowPipeline((v) => !v);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onRun]);

  /** Sets the bench aside before something else goes on it. False means: stay here. */
  async function shelveBench(): Promise<boolean> {
    const hasEdits = renameOps.length > 0 || annotations.length > 0;
    if (!settings.autosaveEnabled) {
      return !(holdsOwnFile || hasEdits)
        || confirm('Autosave is off, so this will discard what is on the workbench. Continue?');
    }
    if (!holdsOwnFile && !hasEdits && !output) return true;
    try {
      await within(STORAGE_PATIENCE_MS, saveSession(sessionPayload, shelfKey(puzzle?.id)));
    } catch {
      return confirm('This browser couldn’t save what is on the workbench. Continue and lose it?');
    }
    if (holdsOwnFile) setShelvedFile(benchFileName ?? 'pasted code');
    return true;
  }

  async function onOpenPuzzle(id: number) {
    if (puzzle?.id !== id && (await shelveBench()) && (await openPuzzle(id))) setShowDaily(false);
  }

  /** Puts the puzzle on the bench away for later, and leaves an empty editor. */
  async function putPuzzleAway(): Promise<boolean> {
    if (!puzzle) return true;
    if (!(await shelveBench())) return false;
    showEmpty();
    // Ready to paste, once the brief has closed and handed focus back.
    requestAnimationFrame(() => inputEditorRef.current?.focus());
    return true;
  }

  /** Puzzles, or just the tool. Takes effect on the bench right away, and on every visit after. */
  async function onToggleOpenWithPuzzle() {
    const on = !settings.openWithPuzzle;
    if (!on && !(await putPuzzleAway())) return;
    setSettings((s) => ({ ...s, openWithPuzzle: on }));
    appendLog([{
      ts: Date.now(),
      level: 'info',
      source: 'daily',
      message: on
        ? 'JSDecloak opens with the daily puzzle again'
        : 'puzzles are off · JSDecloak now opens with an empty editor · Settings › Open with daily puzzle brings them back',
    }]);
    if (on && input.trim() === '' && daily.current) await openPuzzle(daily.current.id);
  }

  async function onRestoreFile() {
    const saved = await loadSession<ProjectFile>(shelfKey(null));
    if (!saved || !isProjectFile(saved)) return setShelvedFile(null);
    if (!(await shelveBench())) return;
    showProject(normalizeProject(saved), null);
    setShowDaily(false);
    // With another file of yours on the bench the two just swapped places. Otherwise the shelf is free.
    if (holdsOwnFile) return;
    await clearSession(shelfKey(null));
    setShelvedFile(null);
  }

  const openLinkedPuzzleRef = useRef<() => void>(() => {});
  useEffect(() => {
    openLinkedPuzzleRef.current = () => {
      const id = takeLinkedPuzzleId();
      if (id === null) return;
      if (daily.released.some((row) => row.id === id)) void onOpenPuzzle(id);
      else appendLog([{ ts: Date.now(), level: 'warn', source: 'daily', message: `there is no puzzle #${id} yet` }]);
    };
  });
  useEffect(() => {
    if (!started) return;
    const onHash = () => openLinkedPuzzleRef.current();
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [started]);

  async function onTryKey(target: Puzzle, guess: string) {
    const result = await daily.tryKey(target, guess);
    appendLog([
      result === 'solved'
        ? { ts: Date.now(), level: 'ok', source: 'daily', message: `#${target.id} ${target.title} · unlocked · the write-up is open` }
        : { ts: Date.now(), level: 'warn', source: 'daily', message: `#${target.id} · "${guess.trim()}" doesn't open it` },
    ]);
    return result;
  }

  function triggerLoad() {
    fileInputRef.current?.click();
  }
  async function onFile(file: File) {
    if (puzzle && !(await shelveBench())) return;
    benchEpochRef.current++;
    setOpenedPuzzle(null);
    // These are about the code that was here before.
    setRenameOps([]);
    setAnnotations([]);
    ranInputRef.current = null;
    if (file.size > 5 * 1024 * 1024) {
      appendLog([{ ts: Date.now(), level: 'warn', source: 'file', message: `large file (${(file.size / 1024 / 1024).toFixed(1)}MB) · processing may take time` }]);
    }
    const text = await file.text();
    setInput(text);
    setFileName(file.name);
    clearOutputRenameUndoFrames();
    setOutput('');
    setSummary(null);
    appendLog([{ ts: Date.now(), level: 'ok', source: 'file', message: `loaded ${file.name} · ${file.size} bytes` }]);
  }

  function onExport() {
    const code = output || input;
    const blob = new Blob([code], { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const base = fileName ? fileName.replace(/\.(js|mjs|cjs|ts)$/i, '') : 'decloaked';
    a.href = url;
    a.download = `${base}.cleaned.js`;
    a.click();
    URL.revokeObjectURL(url);
    appendLog([{ ts: Date.now(), level: 'ok', source: 'export', message: `wrote ${base}.cleaned.js` }]);
  }

  function onExportMap() {
    const entries: RenameMapEntry[] = renameOps.map((op) => ({
      from: op.from,
      to: op.to,
      ...(op.scopePath ? { scopePath: op.scopePath } : {}),
    }));
    const payload = {
      kind: 'jsdecloak-rename-map',
      version: 1,
      savedAt: Date.now(),
      entries,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rename-map.json`;
    a.click();
    URL.revokeObjectURL(url);
    appendLog([{ ts: Date.now(), level: 'ok', source: 'export', message: `wrote rename-map.json · ${entries.length} entries (scope-aware)` }]);
  }

  async function onLoadRenameMap(file: File) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch (e) {
      appendLog([{ ts: Date.now(), level: 'err', source: 'rename-map', message: `parse failed: ${e instanceof Error ? e.message : e}` }]);
      return;
    }

    let entries: RenameMapEntry[] = [];
    if (parsed && typeof parsed === 'object' && 'entries' in parsed && Array.isArray((parsed as { entries: unknown }).entries)) {
      entries = ((parsed as { entries: unknown[] }).entries).filter(
        (e): e is RenameMapEntry =>
          !!e && typeof e === 'object' && typeof (e as RenameMapEntry).from === 'string' && typeof (e as RenameMapEntry).to === 'string',
      );
    } else if (parsed && typeof parsed === 'object') {
      for (const [from, to] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof to === 'string') entries.push({ from, to });
      }
    } else {
      appendLog([{ ts: Date.now(), level: 'err', source: 'rename-map', message: 'unrecognized rename-map format' }]);
      return;
    }

    if (entries.length === 0) {
      appendLog([{ ts: Date.now(), level: 'warn', source: 'rename-map', message: 'rename-map contained no entries' }]);
      return;
    }

    const result = await applyRenames(entries.map(({ from, to, scopePath }) => ({ from, to, ...(scopePath ? { scopePath } : {}) })));
    appendLog([{ ts: Date.now(), level: 'ok', source: 'rename-map', message: `applied ${result.applied.length}/${entries.length} entries` }]);
  }

  function onExportProject() {
    const blob = new Blob([JSON.stringify(sessionPayload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const base = fileName ? fileName.replace(/\.(js|mjs|cjs|ts|json)$/i, '') : 'session';
    a.href = url;
    a.download = `${base}.jsdecloak.json`;
    a.click();
    URL.revokeObjectURL(url);
    appendLog([{ ts: Date.now(), level: 'ok', source: 'project', message: `wrote ${base}.jsdecloak.json · ${renameOps.length} renames · ${annotations.length} notes` }]);
  }

  async function onLoadProject(file: File) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch (e) {
      appendLog([{ ts: Date.now(), level: 'err', source: 'project', message: `parse failed: ${e instanceof Error ? e.message : e}` }]);
      return;
    }
    if (!isProjectFile(parsed)) {
      appendLog([{ ts: Date.now(), level: 'err', source: 'project', message: 'not a JSDecloak project file' }]);
      return;
    }
    if (puzzle && !(await shelveBench())) return;
    const proj = normalizeProject(parsed);
    showProject(proj, proj.puzzleId != null ? await fetchPuzzle(proj.puzzleId).catch(() => null) : null);
    appendLog([{ ts: Date.now(), level: 'ok', source: 'project', message: `loaded project · ${proj.input.length} chars · ${proj.renames.length} renames · ${proj.annotations.length} notes` }]);
  }

  async function onResetSession() {
    if (!confirm('Clear autosave and reset workbench? Unsaved annotations and renames will be lost.')) return;
    await clearSession().catch(() => undefined);
    // A puzzle starts over; anything else makes way for what the page opens with. Solved puzzles and streaks are kept.
    const id = puzzle?.id ?? (settings.openWithPuzzle ? daily.current?.id : 'empty');
    if (typeof id === 'number') await clearSession(shelfKey(id)).catch(() => undefined);
    if (id === 'empty') showEmpty();
    else if (id === undefined || !(await openPuzzle(id, { fresh: true }))) showSample();
    setConfig(DEFAULT_CONFIG);
    appendLog([{ ts: Date.now(), level: 'info', source: 'session', message: 'reset · autosave cleared' }]);
  }

  function onDragOver(e: React.DragEvent, side: 'left' | 'right') {
    e.preventDefault();
    setDragOver(side);
  }
  function onDragLeave() {
    setDragOver(null);
  }
  async function onDrop(e: React.DragEvent, side: 'left' | 'right') {
    e.preventDefault();
    setDragOver(null);
    const file = e.dataTransfer.files[0];
    if (!file) return;
    if (side === 'left') {
      await onFile(file);
    } else {
      const text = await file.text();
      clearOutputRenameUndoFrames();
      setOutput(text);
      appendLog([{ ts: Date.now(), level: 'info', source: 'drop', message: `loaded ${file.name} into output pane (read-only result)` }]);
    }
  }

  /** Renames in the output as a single step, so one undo takes all of them back. */
  async function applyRenames(ops: RenameBatchOp[]) {
    const epoch = benchEpochRef.current;
    const before = outputEditorRef.current?.getModel()?.getValue() ?? output;
    const result = await renameBatch(output || input, ops, config);
    appendLog(result.log);
    if (result.applied.length === 0 || epoch !== benchEpochRef.current) return result;
    const done: RenameOp[] = result.applied.map(({ from, to, scopePath }) => ({ from, to, ts: Date.now(), scopePath }));
    recordOutputRenames(before, result.code, done);
    setOutput(result.code);
    if (result.summary) setSummary(result.summary);
    setRenameOps((prev) => [...prev, ...done]);
    setAnnotations((prev) => done.reduce((notes, op) => migrateAnnotationOnRename(notes, op.from, op.to, op.scopePath), prev));
    return result;
  }

  async function applyQueueRenames(ops: RenameBatchOp[]) {
    appendLog([{ ts: Date.now(), level: 'info', source: 'rename', message: `batch · sending ${ops.length} ops to worker` }]);
    const result = await applyRenames(ops);
    appendLog([{ ts: Date.now(), level: 'ok', source: 'rename', message: `batch · ${result.applied.length} applied / ${result.skipped.length} skipped` }]);
  }

  /** Every run makes the renames again, so this is the way back to the original names. */
  function onClearRenames() {
    if (renameOps.length === 0) return;
    if (!confirm(`Forget ${renameOps.length === 1 ? 'this rename' : `these ${renameOps.length} renames`}? The next run starts from the original names.`)) return;
    setRenameOps([]);
    clearOutputRenameUndoFrames();
    appendLog([{ ts: Date.now(), level: 'info', source: 'rename', message: 'rename list cleared · run the pipeline to get the original names back' }]);
  }

  const puzzleProgress = (puzzle && daily.progress[puzzle.id]) || NO_PROGRESS;
  const currentProgress = daily.current && daily.progress[daily.current.id];

  const outputSize = useMemo(() => new Blob([output || '']).size, [output]);
  const inputSize = useMemo(() => new Blob([input || '']).size, [input]);

  return (
    <div className="h-screen flex flex-col relative scanlines grid-bg" style={{ background: 'var(--color-ink-0)' }}>
      <input
        ref={fileInputRef}
        type="file"
        accept=".js,.mjs,.cjs,.ts,application/javascript,text/javascript,text/plain"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={projectInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onLoadProject(f);
          e.target.value = '';
        }}
      />
      <input
        ref={renameMapInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onLoadRenameMap(f);
          e.target.value = '';
        }}
      />

      <Toolbar
        fileName={benchFileName}
        inputSize={inputSize}
        outputSize={outputSize}
        engine={config.engine}
        running={run.running}
        progressPercent={run.percent}
        currentStep={run.step}
        onLoad={triggerLoad}
        onRun={onRun}
        onStop={stop}
        onExport={onExport}
        onExportMap={onExportMap}
        onLoadMap={() => renameMapInputRef.current?.click()}
        onExportProject={onExportProject}
        onLoadProject={() => projectInputRef.current?.click()}
        onResetSession={onResetSession}
        daily={settings.openWithPuzzle && daily.current ? { id: daily.current.id, solved: currentProgress?.solvedAt != null, open: puzzle?.id === daily.current.id } : null}
        onOpenDaily={() => setShowDaily(true)}
        onOpenPipeline={() => setShowPipeline(true)}
        onOpenRenameQueue={() => setShowQueue(true)}
        onOpenStrings={() => setShowStrings(true)}
        onOpenAnnotations={() => {
          setAnnotationsPrefocus(null);
          setShowAnnotations(true);
        }}
        rightPaneMode={rightPaneMode}
        onToggleRightPane={() => setRightPaneMode((m) => (m === 'output' ? 'diff' : 'output'))}
        stringCount={summary?.strings?.length ?? 0}
        annotationCount={annotations.length}
        obfHighlight={obfHighlight}
        onToggleHighlight={setObfHighlight}
        autosaveEnabled={settings.autosaveEnabled}
        onToggleAutosave={() => setSettings((s) => ({ ...s, autosaveEnabled: !s.autosaveEnabled }))}
        openWithPuzzle={settings.openWithPuzzle}
        onToggleOpenWithPuzzle={() => void onToggleOpenWithPuzzle()}
        theme={settings.theme}
        onSetTheme={(t) => setSettings((s) => ({ ...s, theme: t }))}
      />

      {puzzle && (
        <DailyBar
          key={puzzle.id}
          ref={dailyStripRef}
          puzzle={puzzle}
          progress={puzzleProgress}
          isCurrent={puzzle.id === daily.current?.id}
          shareText={shareText(puzzle, puzzleProgress, daily.stats.streak, location.origin)}
          onTry={(guess) => onTryKey(puzzle, guess)}
          onHint={() => daily.revealHint(puzzle)}
          onExplain={() => setBrief('strip')}
          onOpenPanel={() => setShowDaily(true)}
          onOpenCurrent={() => daily.current && void onOpenPuzzle(daily.current.id)}
          puzzlesOn={settings.openWithPuzzle}
          onLeave={() => void (settings.openWithPuzzle ? onToggleOpenWithPuzzle() : putPuzzleAway())}
        />
      )}

      <div className="flex-1 min-h-0 flex flex-col">
        <div style={{ flex: '1 1 0', minHeight: 0 }} className="relative">
          {rightPaneMode === 'diff' ? (
            <div
              onDragOver={(e) => onDragOver(e, 'left')}
              onDragLeave={onDragLeave}
              onDrop={(e) => onDrop(e, 'left')}
              className={`h-full flex flex-col min-h-0 relative ${dragOver === 'left' ? 'dropzone-active' : ''}`}
            >
              <PaneHeader
                side="right"
                title="diff · input (original) vs output (modified)"
                meta={
                  output
                    ? `${input.length} chars in · ${output.length} chars out · ${summary?.obfuscatedCount ?? 0} flagged in parse`
                    : `${input.length} chars in · awaiting pipeline run for output`
                }
              />
              <div className="flex-1 min-h-0 relative">
                {run.running && (
                  <div className="absolute inset-x-0 top-0 z-10">
                    <div className="h-0.5 bg-line">
                      <div className="h-full bg-amber transition-all" style={{ width: `${run.percent}%` }} />
                    </div>
                  </div>
                )}
                {!output && !run.running && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
                    <div className="text-center txt-bone-4">
                      <div className="text-[40px] mb-4" style={{ fontFamily: 'var(--font-display)' }}>∅</div>
                      <div className="text-[11px] uppercase tracking-[0.18em]">no output yet</div>
                      <div className="text-[10px] mt-2">press <kbd>⌘ ↵</kbd> or click run</div>
                    </div>
                  </div>
                )}
                <DiffPane original={input} modified={output} monacoThemeId={monacoThemeIdForAppTheme(settings.theme)} />
              </div>
            </div>
          ) : (
            <Splitter
              direction="vertical"
              initial={50}
              first={
                <div
                  onDragOver={(e) => onDragOver(e, 'left')}
                  onDragLeave={onDragLeave}
                  onDrop={(e) => onDrop(e, 'left')}
                  className={`h-full flex flex-col ${dragOver === 'left' ? 'dropzone-active' : ''}`}
                  style={{ borderRight: '1px solid var(--color-line)' }}
                >
                  <PaneHeader
                    side="left"
                    title="input · obfuscated"
                    meta={`${input.length} chars · ${input.split('\n').length} lines`}
                  />
                  <div className="flex-1 min-h-0 relative">
                    {!started && (
                      <div className="daily-waiting absolute inset-0 flex items-center justify-center pointer-events-none z-10 txt-bone-4 text-[11px]">
                        opening your last session…
                      </div>
                    )}
                    {started && input === '' && (
                      <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
                        <div className="text-center txt-bone-4">
                          <div className="text-[40px] mb-4" style={{ fontFamily: 'var(--font-display)' }}>∅</div>
                          <div className="text-[11px] uppercase tracking-[0.18em]">no input yet</div>
                          <div className="text-[10px] mt-2">paste code here, drop a file, or use File › Load file…</div>
                        </div>
                      </div>
                    )}
                    <CodeEditor
                      value={input}
                      onChange={setInput}
                      highlightObfuscated={obfHighlight}
                      disableRename
                      path="jsdecloak-input/source.js"
                      beforeMount={onInputMonacoBeforeMount}
                      onMount={onInputEditorMount}
                      language="javascript"
                      appTheme={settings.theme}
                    />
                  </div>
                </div>
              }
              second={
                <div
                  onDragOver={(e) => onDragOver(e, 'right')}
                  onDragLeave={onDragLeave}
                  onDrop={(e) => onDrop(e, 'right')}
                  className={`h-full flex flex-col ${dragOver === 'right' ? 'dropzone-active' : ''}`}
                >
                  <PaneHeader
                    side="right"
                    title="output · cleaned"
                    meta={
                      output
                        ? `${output.length} chars · ${output.split('\n').length} lines · ${summary?.obfuscatedCount ?? 0} flagged`
                        : 'awaiting pipeline run'
                    }
                  />
                  <div className="flex-1 min-h-0 relative">
                    {!output && !run.running && (
                      <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
                        <div className="text-center txt-bone-4">
                          <div className="text-[40px] mb-4" style={{ fontFamily: 'var(--font-display)' }}>∅</div>
                          <div className="text-[11px] uppercase tracking-[0.18em]">no output yet</div>
                          <div className="text-[10px] mt-2">press <kbd>⌘ ↵</kbd> or click run</div>
                        </div>
                      </div>
                    )}
                    {run.running && (
                      <div className="absolute inset-x-0 top-0 z-10">
                        <div className="h-0.5 bg-line">
                          <div className="h-full bg-amber transition-all" style={{ width: `${run.percent}%` }} />
                        </div>
                      </div>
                    )}
                    <CodeEditor
                      value={output}
                      onChange={setOutput}
                      highlightObfuscated={obfHighlight}
                      path="jsdecloak-output/deobfuscated.js"
                      language="javascript"
                      bindingNotesBridge={getOutputBindingNotesBridge}
                      onMount={onOutputEditorMount}
                      noteGutterMarks={outputNoteGutterMarks}
                      appTheme={settings.theme}
                    />
                  </div>
                </div>
              }
            />
          )}
        </div>

        <BottomDrawer
          ref={drawerRef}
          log={log}
          summary={summary}
          renames={renameOps}
          output={output}
          onClear={() => {
            setLog([]);
          }}
          onClearRenames={onClearRenames}
          onRevealInOutput={revealInOutput}
        />
      </div>

      <div className="flex items-center justify-between px-3 py-1 border-t text-[10px] txt-bone-3" style={{ borderColor: 'var(--color-line)', background: 'var(--color-ink-1)' }}>
        <div className="flex items-center gap-3">
          <span className={run.running ? 'txt-amber' : 'txt-matrix'}>● {run.running ? 'busy' : 'idle'}</span>
          <span>engine: <span className="txt-bone-1">{config.engine}</span></span>
          <span>steps: <span className="txt-bone-1">{config.steps.filter((s) => s.enabled).length}/{config.steps.length}</span></span>
          {summary?.ok && <span>parse: <span className="txt-matrix">ok</span></span>}
          {summary && !summary.ok && <span>parse: <span className="txt-rust">err</span></span>}
        </div>
        <div className="flex items-center gap-3">
          <span>renames: <span className="txt-bone-1">{renameOps.length}</span></span>
          <span><kbd>⌘ ↵</kbd> run · <kbd>⌘ ⇧ p</kbd> pipeline · <kbd>F2</kbd> rename (output)</span>
        </div>
      </div>

      {puzzle && brief && (
        <DailyBrief
          key={`brief-${puzzle.id}`}
          puzzle={puzzle}
          isCurrent={puzzle.id === daily.current?.id}
          stats={daily.stats}
          stripRef={dailyStripRef}
          fromStrip={brief === 'strip'}
          onClose={() => {
            setBrief(null);
            markBriefed(puzzle.id);
          }}
          onUseOwnCode={settings.openWithPuzzle ? () => {
            markBriefed(puzzle.id);
            void onToggleOpenWithPuzzle();
          } : null}
        />
      )}
      {showDaily && (
        <DailyPanel
          released={daily.released}
          progress={daily.progress}
          stats={daily.stats}
          openId={puzzle?.id ?? null}
          error={daily.error}
          shelvedFile={shelvedFile}
          onOpen={(id) => {
            // The archive has just shown what this one is about.
            markBriefed(id);
            void onOpenPuzzle(id);
          }}
          onRestoreFile={() => void onRestoreFile()}
          onClose={() => setShowDaily(false)}
        />
      )}
      {showPipeline && (
        <PipelinePanel
          config={config}
          onChange={setConfig}
          onClose={() => setShowPipeline(false)}
        />
      )}
      {showQueue && (
        <RenameQueue
          code={output || input}
          onApply={applyQueueRenames}
          onClose={() => setShowQueue(false)}
          busy={renameBusy}
        />
      )}
      {showStrings && summary?.strings && (
        <StringsPanel
          strings={summary.strings}
          parseSourceLength={summary.parseSourceLength ?? output.length}
          onClose={() => setShowStrings(false)}
          onReveal={(req) => {
            if (rightPaneMode !== 'output') setRightPaneMode('output');
            revealInOutput(req);
            setShowStrings(false);
          }}
        />
      )}
      {showAnnotations && (
        <AnnotationsPanel
          symbols={summary?.symbols ?? []}
          annotations={annotations}
          parseSourceLength={summary?.parseSourceLength ?? output.length}
          onChange={setAnnotations}
          onClose={() => {
            setShowAnnotations(false);
            setAnnotationsPrefocus(null);
          }}
          onReveal={(req) => {
            if (rightPaneMode !== 'output') setRightPaneMode('output');
            revealInOutput(req);
            setShowAnnotations(false);
          }}
          prefocusBinding={annotationsPrefocus}
          onPrefocusConsumed={clearAnnotationsPrefocus}
        />
      )}
    </div>
  );
}

function PaneHeader({ title, meta, side }: { title: string; meta: string; side: 'left' | 'right' }) {
  return (
    <div className="panel-header">
      <span className="flex items-center gap-2">
        <span className={side === 'left' ? 'txt-rust' : 'txt-matrix'}>{side === 'left' ? '◧' : '◨'}</span>
        {title}
      </span>
      <span className="txt-bone-4 normal-case tracking-normal">{meta}</span>
    </div>
  );
}
