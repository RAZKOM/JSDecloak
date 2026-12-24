import { parse } from '@babel/parser';
import { getOuterBindingIdentifiers } from '@babel/types';

export interface ReplInput {
  code: string;
  /** It ends in an expression, so even `undefined` is an answer worth printing. */
  hasValue: boolean;
  /** What it declares at the top level, for later lines to use. */
  names: string[];
  /** It stops halfway, like `function f() {`. */
  unfinished: boolean;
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
    return { code: source, hasValue: true, names: [], unfinished: ranOut(e, source) };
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
  };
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
