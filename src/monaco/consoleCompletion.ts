import type { IDisposable, languages } from 'monaco-editor';
import type { ConsoleSession } from '../hooks/useConsole';

type MonacoModule = typeof import('monaco-editor');

export const CONSOLE_MODEL_PATH = 'jsdecloak-console/prompt.js';

/** Nobody types this much. It's pasted, and reading all of it for every name would be slow. */
const MAX_COMPLETED = 20_000;

const KEYWORDS = ('async await break case catch class const continue default delete do else false finally for function if in instanceof '
  + 'let new null of return static super switch this throw true try typeof var void while yield').split(' ');

/** The names used in the line itself, like the parameters of a function that isn't finished yet. */
function namesIn(monaco: MonacoModule, code: string): string[] {
  const lines = code.split('\n');
  return monaco.editor.tokenize(code, 'javascript').flatMap((tokens, i) =>
    tokens.flatMap(({ type, offset }, j) => (type.startsWith('identifier') ? [lines[i].slice(offset, tokens[j + 1]?.offset)] : [])));
}

/**
 * Completes names in the console's prompt from what's really there: the script that was loaded, the
 * variables from earlier lines, and the properties of actual values.
 */
export function registerConsoleCompletion(monaco: MonacoModule, getSession: () => ConsoleSession): IDisposable {
  const { CompletionItemKind: Kind } = monaco.languages;
  const KINDS = { function: Kind.Function, class: Kind.Class, value: Kind.Variable };

  return monaco.languages.registerCompletionItemProvider(
    // Exclusive, because the editor's own suggestions are about web pages and the two big panes.
    { language: 'javascript', pattern: `**/${CONSOLE_MODEL_PATH}`, exclusive: true },
    {
      triggerCharacters: ['.'],
      async provideCompletionItems(model, position) {
        if (model.getValueLength() > MAX_COMPLETED) return { suggestions: [] };
        const code = model.getValue(monaco.editor.EndOfLinePreference.LF);
        const { startColumn, endColumn } = model.getWordUntilPosition(position);
        const { lineNumber } = position;
        const start = new monaco.Range(1, 1, lineNumber, position.column);
        const before = model.getValueInRange(start, monaco.editor.EndOfLinePreference.LF);
        const lastToken = monaco.editor.tokenize(before, 'javascript').at(-1)?.at(-1)?.type ?? '';
        if (/string|comment|regexp/.test(lastToken)) return { suggestions: [] };

        const session = getSession();
        const found = await session.suggest(before);
        const range = new monaco.Range(lineNumber, startColumn, lineNumber, endColumn);
        const suggestions: languages.CompletionItem[] = [];
        const add = (item: Pick<languages.CompletionItem, 'label' | 'kind' | 'insertText'> & Partial<languages.CompletionItem>, level: number) => {
          const name = typeof item.label === 'string' ? item.label : item.label.label;
          suggestions.push({ range, sortText: `${String(level).padStart(2, '0')}${name}`, ...item });
        };

        const isAfterDot = /\.\s*[\w$]*$/.test(before) && !/\.\.\.\s*[\w$]*$/.test(before);
        const dot = isAfterDot ? before.slice(0, before.length - (endColumn - startColumn)).lastIndexOf('.') : -1;
        for (const { name, type, note, level } of found) {
          const label = type === 'value' ? { label: name, description: note } : { label: name, detail: note };
          if (/^[A-Za-z_$][\w$]*$/.test(name)) {
            add({ label, kind: KINDS[type], insertText: name }, level);
          } else if (isAfterDot && before[dot - 1] !== '?') {
            // `list.my-name` has to become `list["my-name"]`.
            const at = model.getPositionAt(dot);
            const dotRange = new monaco.Range(at.lineNumber, at.column, at.lineNumber, at.column + 1);
            add({ label, kind: KINDS[type], insertText: `[${JSON.stringify(name)}]`, filterText: name, additionalTextEdits: [{ range: dotRange, text: '' }] }, level);
          }
        }
        if (!isAfterDot) {
          const known = new Set(found.map(({ name }) => name));
          const typing = model.getWordAtPosition(position)?.word;
          for (const name of new Set(namesIn(monaco, code))) {
            if (!known.has(name) && name !== typing) add({ label: name, kind: Kind.Variable, insertText: name }, 0);
          }
          for (const word of KEYWORDS) add({ label: word, kind: Kind.Keyword, insertText: word }, 1);
        }
        // Only at the end of a single line, since a suggestion can't replace more than that.
        if (before === code && lineNumber === 1 && code.trim()) {
          for (const line of session.similarLines(code)) {
            if (!line.includes('\n')) add({ label: { label: line, description: 'earlier' }, kind: Kind.Text, insertText: line, filterText: line, range: start }, 99);
          }
        }
        return { suggestions };
      },
    },
  );
}
