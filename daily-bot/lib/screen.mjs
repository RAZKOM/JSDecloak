/**
 * Static rules for generated code.
 *
 * The site evaluates parts of a puzzle in the visitor's browser (webcrack's string decoders), and
 * players paste whole puzzles into DevTools. So a puzzle may only compute on strings and numbers:
 * nothing here can name the network, the DOM, a timer, or a way back to the global object.
 */
import { parse } from '@babel/parser';
import babelTraverse from '@babel/traverse';

const traverse = babelTraverse.default ?? babelTraverse;

export const ALLOWED_GLOBALS = [
  'Array', 'BigInt', 'Boolean', 'Error', 'Infinity', 'Int32Array', 'JSON', 'Map', 'Math', 'NaN',
  'Number', 'Object', 'RangeError', 'Set', 'String', 'TypeError', 'Uint8Array', 'Uint16Array',
  'Uint32Array', 'console', 'isNaN', 'parseFloat', 'parseInt', 'undefined',
];

export const FORBIDDEN_NAMES = [
  'constructor', 'prototype', '__proto__', '__defineGetter__', '__defineSetter__',
  '__lookupGetter__', '__lookupSetter__', 'caller', 'callee', 'defineProperty',
  'defineProperties', 'getPrototypeOf', 'setPrototypeOf', 'getOwnPropertyDescriptor',
  'getOwnPropertyDescriptors', 'random',
];

const allowedGlobals = new Set(ALLOWED_GLOBALS);
const forbiddenNames = new Set(FORBIDDEN_NAMES);

const BANNED_NODES = new Map([
  ['AwaitExpression', 'await'],
  ['DebuggerStatement', 'debugger'],
  ['ExportAllDeclaration', 'export'],
  ['ExportDefaultDeclaration', 'export'],
  ['ExportNamedDeclaration', 'export'],
  ['Import', 'import()'],
  ['ImportDeclaration', 'import'],
  ['ImportExpression', 'import()'],
  ['MetaProperty', 'new.target and import.meta'],
  ['WithStatement', 'with'],
]);

/** `__TARGET__` in a template: the bot fills it with a constant computed by encode(). */
export const PLACEHOLDER = /__([A-Z][A-Z0-9_]*?)__/g;

export function parseScript(code) {
  return parse(code, { sourceType: 'script' });
}

/** Every string literal and template chunk in the code. */
export function stringLiterals(code) {
  const found = [];
  traverse(parseScript(code), {
    StringLiteral(path) { found.push(path.node.value); },
    TemplateElement(path) { found.push(path.node.value.cooked ?? ''); },
  });
  return found;
}

/** Returns a list of rule violations; empty means the code passed. */
export function screen(code, label) {
  let ast;
  try {
    ast = parseScript(code);
  } catch (e) {
    return [`${label} does not parse: ${e.message}`];
  }

  const problems = new Set();
  const flag = (node, message) => problems.add(`${label}, line ${node.loc?.start.line ?? '?'}: ${message}`);
  const checkName = (node, name) => {
    if (forbiddenNames.has(name)) flag(node, `\`${name}\` is not allowed`);
  };

  traverse(ast, {
    enter(path) {
      const banned = BANNED_NODES.get(path.type);
      if (banned) flag(path.node, `${banned} is not allowed`);
    },
    Program(path) {
      for (const [name, node] of Object.entries(path.scope.globals)) {
        if (allowedGlobals.has(name) || /^__[A-Z][A-Z0-9_]*__$/.test(name)) continue;
        flag(node, `\`${name}\` is not defined here and is not an allowed global`);
      }
    },
    Function(path) {
      if (path.node.async) flag(path.node, 'async functions are not allowed');
    },
    ThisExpression(path) {
      if (!path.findParent((p) => p.isClass())) flag(path.node, '`this` is only allowed inside a class');
    },
    MemberExpression(path) {
      const { object, property, computed } = path.node;
      if (!computed) checkName(property, property.name);
      if (object.type === 'Identifier' && object.name === 'console' && (computed || property.name !== 'log')) {
        flag(path.node, 'only console.log is allowed on console');
      }
    },
    OptionalMemberExpression(path) {
      if (!path.node.computed) checkName(path.node.property, path.node.property.name);
    },
    // Destructuring reaches properties too: const { constructor: C } = [].
    ObjectProperty(path) {
      if (!path.node.computed && path.node.key.type === 'Identifier') checkName(path.node.key, path.node.key.name);
    },
    StringLiteral(path) {
      checkName(path.node, path.node.value);
      if (/https?:|www\./i.test(path.node.value)) flag(path.node, 'links are not allowed');
    },
    TemplateElement(path) {
      const text = path.node.value.cooked ?? '';
      checkName(path.node, text);
      if (/https?:|www\./i.test(text)) flag(path.node, 'links are not allowed');
    },
  });

  return [...problems];
}
