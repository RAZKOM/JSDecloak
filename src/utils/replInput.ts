import { parse, parseExpression } from '@babel/parser';
import { getOuterBindingIdentifiers, isIdentifier, isNumericLiteral, isStringLiteral, type Node, type Statement } from '@babel/types';

export interface ReplInput {
  code: string;
  /** It ends in an expression, so even `undefined` is an answer worth printing. */
  hasValue: boolean;
  /** What it declares at the top level, for later lines to use. */
  names: string[];
  /** It stops halfway, like `function f() {`. */
  unfinished: boolean;
  /** It isn't JavaScript, or not yet. */
  isBroken: boolean;
  /** Set if all it does is look something up, like `list[0].name`. */
  path: string[] | null;
}

/**
 * Gets what was typed in the console ready for a global `eval`, so each line can use what earlier
 * lines declared, and declare it again. By itself `eval` forgets every `let`, `const` and `class`
 * once it's done, and in strict code the functions too.
 */
export function prepareReplInput(source: string): ReplInput {
  const code = isObjectLiteral(source) ? `(${source}\n)` : source;
  let program;
  try {
    program = parse(code, { sourceType: 'script' }).program;
  } catch (e) {
    // Real mistakes go to `eval` as they are: it words them the way the browser's console does.
    return { code: source, hasValue: true, names: [], unfinished: ranOut(e, source), isBroken: true, path: null };
  }

  const edits: Array<[start: number, end: number, text: string]> = [];
  for (const { start, end, value } of program.directives) {
    if (value.value === 'use strict') edits.push([start!, end!, '']);
  }
  const names: string[] = [];
  for (const node of program.body) {
    if (/^(Function|Class|Variable)Declaration$/.test(node.type)) names.push(...Object.keys(getOuterBindingIdentifiers(node)));
    if (node.type === 'ClassDeclaration') {
      edits.push([node.start!, node.start!, `var ${node.id!.name} = `], [node.end!, node.end!, ';']);
    } else if (node.type === 'VariableDeclaration' && (node.kind === 'let' || node.kind === 'const')) {
      edits.push([node.start!, node.start! + node.kind.length, 'var']);
      // `let x;` empties an x that already exists. `var x;` would leave it alone.
      for (const { init, end } of node.declarations) {
        if (!init) edits.push([end!, end!, ' = undefined']);
      }
    }
  }

  const last = program.body.at(-1) ?? program.directives.at(-1);
  return {
    code: edits.reduceRight((text, [start, end, insert]) => text.slice(0, start) + insert + text.slice(end), code),
    hasValue: last?.type === 'ExpressionStatement' || last?.type === 'Directive',
    names: [...new Set(names)],
    unfinished: false,
    isBroken: false,
    path: program.directives.length === 0 && program.body.length === 1 ? pathOf(program.body[0]) : null,
  };
}

function pathOf(node: Statement | Node): string[] | null {
  if (node.type === 'ExpressionStatement') return pathOf(node.expression);
  if (isIdentifier(node)) return [node.name];
  if (node.type !== 'MemberExpression') return null;
  const { property, computed } = node;
  const key = computed ? ((isStringLiteral(property) || isNumericLiteral(property)) ? String(property.value) : null) : isIdentifier(property) ? property.name : null;
  const start = pathOf(node.object);
  return start && key !== null ? [...start, key] : null;
}

/** As far back as an expression in front of a dot is looked for. */
const MAX_RECEIVER = 300;
const CAN_HAVE_MEMBERS = /^(Identifier|ThisExpression|(Optional)?(Member|Call)Expression|NewExpression|(String|Template|RegExp)Literal|TaggedTemplateExpression|ArrayExpression)$/;

export interface CompletionTarget {
  code: string;
  /** Set if it only takes looking something up. Empty if there's no dot, so any name can go there. */
  path: string[] | null;
}

/**
 * What the name being typed at the end of `before` belongs to: the `list[0]` in
 * `print(list[0].na`. Null if that's unclear.
 */
export function completionTarget(before: string): CompletionTarget | null {
  const head = before.replace(/[\w$]*$/, '').trimEnd();
  if (!head.endsWith('.') || head.endsWith('...')) return { code: '', path: [] };
  const text = head.replace(/\??\.$/, '');

  // The longest piece of code right before the dot that is one expression, and that a dot can follow.
  let found: { node: Node; code: string } | null = null;
  for (let start = text.length - 1; start >= Math.max(0, text.length - MAX_RECEIVER); start--) {
    if (/\s/.test(text[start]) || (/[\w$]/.test(text[start]) && /[\w$.]/.test(text[start - 1] ?? ''))) continue;
    const code = text.slice(start);
    try {
      const node = parseExpression(code);
      const isCallable = node.type !== 'NewExpression' || code.trimEnd().endsWith(')');
      if (node.extra?.parenthesized || (CAN_HAVE_MEMBERS.test(node.type) && isCallable)) found = { node, code };
    } catch { /* It starts further back. */ }
  }
  if (!found) return null;
  return { code: `(${found.code})`, path: found.node.extra?.parenthesized ? null : pathOf(found.node) };
}

/** `{a: 1}` alone on a line is a block to JavaScript, but at a prompt it's meant as an object. */
function isObjectLiteral(source: string): boolean {
  if (!/^\s*\{/.test(source)) return false;
  try {
    parse(`(${source}\n)`, { sourceType: 'script' });
    return true;
  } catch {
    return false;
  }
}

/** The parser reached the end and wanted more, rather than tripping over something on the way. */
function ranOut(e: unknown, source: string): boolean {
  const { pos = -1, reasonCode } = e as { pos?: number; reasonCode?: string };
  return pos >= source.trimEnd().length || reasonCode === 'UnterminatedTemplate' || reasonCode === 'UnterminatedComment';
}
