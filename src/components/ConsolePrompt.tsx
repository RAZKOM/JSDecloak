import { useMonaco } from '@monaco-editor/react';
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { KeyCode, KeyMod, type editor } from 'monaco-editor';
import type { ConsoleSession } from '../hooks/useConsole';
import { CONSOLE_MODEL_PATH, registerConsoleCompletion } from '../monaco/consoleCompletion';

export interface PromptHandle {
  focus: () => void;
}

interface Props {
  ref?: Ref<PromptHandle>;
  session: ConsoleSession;
  /** What the line would give if it was run now. Null if there's nothing to say. */
  onPredict: (text: string | null) => void;
  /** Someone types in it, or it takes up more room than before. */
  onChange: () => void;
}

/** Wait for a pause this long before trying out what's typed. */
const PAUSE_MS = 80;
/** By now, the last answer shouldn't be there any more. It's about other code. */
const OUTDATED_MS = 200;
/** Longer code than this scrolls. */
const MAX_LINES = 14;

const OPTIONS: editor.IStandaloneEditorConstructionOptions = {
  ariaLabel: 'Console input',
  placeholder: '// enter runs it · tab completes · shift + enter adds a line · ↑ brings back earlier lines',
  automaticLayout: true,
  wordWrap: 'on',
  lineNumbers: 'off',
  lineDecorationsWidth: 0,
  lineNumbersMinChars: 0,
  glyphMargin: false,
  folding: false,
  minimap: { enabled: false },
  overviewRulerLanes: 0,
  overviewRulerBorder: false,
  hideCursorInOverviewRuler: true,
  scrollBeyondLastLine: false,
  scrollbar: { verticalScrollbarSize: 6, horizontal: 'hidden', useShadows: false, alwaysConsumeMouseWheel: false },
  renderLineHighlight: 'none',
  renderValidationDecorations: 'off',
  occurrencesHighlight: 'off',
  selectionHighlight: false,
  guides: { indentation: false },
  bracketPairColorization: { enabled: false },
  stickyScroll: { enabled: false },
  contextmenu: false,
  links: false,
  tabSize: 2,
  // Tab takes a suggestion. Without one it moves on, like in any other field.
  tabFocusMode: true,
  acceptSuggestionOnEnter: 'off',
  quickSuggestionsDelay: 0,
  suggest: { preview: true },
  fixedOverflowWidgets: true,
};

/**
 * Whether the cursor is between the braces of a function, loop or class. They close by themselves,
 * so the code can be complete there while someone is still writing it.
 */
function isInBlock(monaco: typeof import('monaco-editor'), before: string): boolean {
  const open: string[] = [];
  const lines = before.split('\n');
  let start = 0;
  monaco.editor.tokenize(before, 'javascript').forEach((tokens, i) => {
    tokens.forEach(({ type, offset }, j) => {
      if (!type.startsWith('delimiter')) return;
      const end = tokens[j + 1]?.offset ?? lines[i].length;
      for (let at = offset; at < end; at++) {
        const char = lines[i][at];
        if ('([{'.includes(char)) open.push(char === '{' ? before.slice(0, start + at) : '');
        else if (')]}'.includes(char)) open.pop();
      }
    });
    start += lines[i].length + 1;
  });
  const inFront = open.at(-1);
  return Boolean(inFront) && /(\)|=>|;|\{|\}|\b(else|do|try|finally|static)|\bclass\b[^(){};]*)\s*$/.test(inFront!);
}

/** The console's input line: an editor of its own, with the same completion list as the big ones. */
export function ConsolePrompt({ ref, session, onPredict, onChange }: Props) {
  const monaco = useMonaco();
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const predictRef = useRef<() => void>(null);
  const latestRef = useRef({ session, onPredict, onChange });
  useEffect(() => {
    latestRef.current = { session, onPredict, onChange };
  });
  useImperativeHandle(ref, () => ({ focus: () => editorRef.current?.focus() }), []);

  // What has just run may change what the line would give.
  useEffect(() => {
    if (!session.running) predictRef.current?.();
  }, [session.running]);

  useEffect(() => {
    const host = hostRef.current;
    if (!monaco || !host) return;
    const { draftRef } = latestRef.current.session;
    const style = getComputedStyle(host);
    const lineHeight = parseFloat(style.lineHeight);
    const model = monaco.editor.createModel(draftRef.current, 'javascript', monaco.Uri.parse(CONSOLE_MODEL_PATH));
    // Windows would have its own line endings in it.
    const { LF } = monaco.editor.EndOfLinePreference;
    const typed = () => model.getValue(LF);
    const ed = monaco.editor.create(host, { ...OPTIONS, model, fontSize: parseFloat(style.fontSize), lineHeight, fontFamily: style.fontFamily });
    editorRef.current = ed;
    const completion = registerConsoleCompletion(monaco, () => latestRef.current.session);

    const fit = () => {
      host.style.height = `${Math.min(ed.getContentHeight(), MAX_LINES * lineHeight)}px`;
      ed.layout();
      latestRef.current.onChange();
    };
    fit();
    ed.onDidContentSizeChange(({ contentHeightChanged }) => {
      if (contentHeightChanged) fit();
    });

    /** True once someone has picked from the list with the arrow keys, so Enter means "this one". */
    const isPicking = ed.createContextKey<boolean>('jsdecloakConsolePicking', false);
    let pause = 0;
    let lastQuestion = 0;
    const predict = async () => {
      const question = ++lastQuestion;
      const show = (text: string | null) => {
        if (question === lastQuestion) latestRef.current.onPredict(text);
      };
      const outdated = window.setTimeout(show, OUTDATED_MS, null);
      const text = await latestRef.current.session.predict(draftRef.current);
      window.clearTimeout(outdated);
      show(text);
    };
    predictRef.current = predict;
    void predict();
    ed.onDidChangeModelContent(() => {
      isPicking.set(false);
      draftRef.current = typed();
      latestRef.current.onChange();
      window.clearTimeout(pause);
      if (draftRef.current.trim()) pause = window.setTimeout(predict, PAUSE_MS);
      else void predict();
    });

    const newLine = () => ed.trigger('keyboard', 'type', { text: '\n' });
    const run = () => {
      if (latestRef.current.session.submit(typed())) ed.setValue('');
      else newLine();
    };
    const recall = (step: -1 | 1) => () => {
      const { lineNumber } = ed.getPosition()!;
      const edge = step < 0 ? 1 : model.getLineCount();
      const text = lineNumber === edge ? latestRef.current.session.recall(step, typed()) : null;
      if (text === null) return ed.trigger('keyboard', step < 0 ? 'cursorUp' : 'cursorDown', {});
      ed.setValue(text);
      // Where the same key goes on to the next line, even if this one is several lines long.
      const line = step < 0 ? 1 : model.getLineCount();
      ed.setPosition({ lineNumber: line, column: model.getLineMaxColumn(line) });
    };
    const take = () => ed.trigger('keyboard', 'acceptSelectedSuggestion', {});
    const pick = (command: string) => () => {
      isPicking.set(true);
      ed.trigger('keyboard', command, {});
    };
    const LIST = 'editorTextFocus && suggestWidgetVisible';
    const NO_LIST = 'editorTextFocus && !suggestWidgetVisible';
    const PICKED = `${LIST} && jsdecloakConsolePicking`;
    const NOT_PICKED = 'editorTextFocus && !(suggestWidgetVisible && jsdecloakConsolePicking)';
    const keys: Array<[id: string, key: number, when: string, action: () => void]> = [
      ['take', KeyCode.Enter, PICKED, take],
      // The rest of the name is already there in grey, so moving on to its end takes it too.
      ['fill', KeyCode.RightArrow, LIST, () => {
        if (model.getOffsetAt(ed.getPosition()!) === model.getValueLength()) take();
        else ed.trigger('keyboard', 'cursorRight', {});
      }],
      ['enter', KeyCode.Enter, NOT_PICKED, () => {
        const { lineNumber, column } = ed.getPosition()!;
        if (isInBlock(monaco, model.getValueInRange(new monaco.Range(1, 1, lineNumber, column), LF))) newLine();
        else run();
      }],
      ['run', KeyMod.CtrlCmd | KeyCode.Enter, 'editorTextFocus', run],
      // Control on a Mac, which would run the pipeline.
      ['run.control', KeyMod.WinCtrl | KeyCode.Enter, 'editorTextFocus', run],
      ['next', KeyCode.DownArrow, LIST, pick('selectNextSuggestion')],
      ['previous', KeyCode.UpArrow, LIST, pick('selectPrevSuggestion')],
      ['earlier', KeyCode.UpArrow, NO_LIST, recall(-1)],
      ['later', KeyCode.DownArrow, NO_LIST, recall(1)],
    ];
    for (const [id, key, when, action] of keys) {
      ed.addAction({ id: `jsdecloak.console.${id}`, label: `Console: ${id}`, keybindings: [key], keybindingContext: when, run: action });
    }
    ed.onKeyDown((e) => {
      // A rename here would reach into the big panes, and a search box or a menu wouldn't fit in.
      const { key } = e.browserEvent;
      if (/^F\d+$/.test(key) || ((e.ctrlKey || e.metaKey) && /^[fgho]$/i.test(key))) e.stopPropagation();
    });
    ed.focus();

    return () => {
      window.clearTimeout(pause);
      lastQuestion++;
      predictRef.current = null;
      completion.dispose();
      ed.dispose();
      model.dispose();
      editorRef.current = null;
    };
  }, [monaco]);

  return <div ref={hostRef} className="console-input" />;
}
