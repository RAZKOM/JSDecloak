// Checks the console tab: that lines build on each other like in the browser's own console, that
// Enter knows when code isn't finished, and that what gets printed reads well.
//
// Run with: node scripts/smoke-console.mjs   (Node 22.18+ loads the .ts files directly)

import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { prepareReplInput } from '../src/utils/replInput.ts';

let pass = 0, fail = 0;
function check(name, got, wanted) {
  if (got === wanted) { console.log(`  PASS  ${name}`); pass++; }
  else { console.log(`  FAIL  ${name}\n        got    ${got}\n        wanted ${wanted}`); fail++; }
}

const WORKER = readFileSync(new URL('../src/workers/console.worker.js', import.meta.url), 'utf8');

/** The real worker in a global of its own. Takes lines, returns everything they printed. */
function openConsole() {
  const printed = [];
  const listeners = {};
  const context = vm.createContext({
    postMessage: ({ text }) => { if (text !== null) printed.push(text); },
    addEventListener: (type, listener) => { listeners[type] = listener; },
    console: {},
  });
  vm.runInContext('globalThis.self = globalThis;', context);
  vm.runInContext(WORKER, context);
  return (...lines) => {
    for (const line of lines) listeners.message({ data: { run: 1, ...prepareReplInput(line) } });
    return printed.splice(0).join('\n');
  };
}
const type = (...lines) => openConsole()(...lines);

console.log('\n[1] lines build on each other');
check('let, let, xor', type('let varA = 35', 'let varB =255', 'varA ^ varB'), '220');
check('const, functions and classes stay too', type('const k = 3', 'function f(n) { return n ^ k }', 'class C { x = f(4) }', 'new C().x'), '7');
check('declaring it again replaces it', type('let a = 1', 'const a = 2', 'let a = a + 5', 'a'), '7');
check('declaring it without a value empties it', type('let a = 1', 'let a', 'a'), 'undefined');
check('destructuring', type('const { x, y: [z, ...rest] } = { x: 1, y: [2, 3, 4] }', '[x, z, rest]'), '[1, 2, [3, 4]]');
check('strict code keeps its functions', type("'use strict'; const k = 1; function f(n) { return n ^ k }", 'f(4)'), '5');
check('let inside a loop or block is left alone', type('let i = 9', 'for (let i = 0; i < 3; i++) { let x = i }', '[i, typeof x]'), '[9, "undefined"]');
check('several lines at once', type('let a = 35\nlet b = 255\na ^ b'), '220');
check('names the console uses itself', type('let Map = 1, JSON = 2, String = 3, Object = 4', '["x", Map + JSON + String + Object]'), '["x", 10]');

console.log('\n[2] finished or not');
for (const code of ['function f() {', 'foo(', 'let x =', '[1, 2', 'a ?', '`abc', '/* abc', 'if (a) {\n  b()', 'foo( // why']) {
  check(`waits for more: ${JSON.stringify(code)}`, prepareReplInput(code).unfinished, true);
}
for (const code of ['1 + 1', 'foo)', '"abc', '5 5', '/abc', 'let a = 1; let a = 2', '// just a comment', 'let x = 5 // done']) {
  check(`runs: ${JSON.stringify(code)}`, prepareReplInput(code).unfinished, false);
}

console.log('\n[3] what gets printed');
check('declarations print nothing', type('let a = 1', 'function f() {}', 'if (a) { let b }', '// hi'), '');
check('an empty answer does', type('(() => {})()'), 'undefined');
check('text is quoted, with unprintable characters spelled out', type(String.raw`'a"b\x00\n'`), String.raw`"a\"b\u0000\n"`);
check('numbers', type('[-0, 10n, NaN, 0x1f]'), '[-0, 10n, NaN, 31]');
check('objects', type('({ a: 1, "b-c": [null], f() {}, get g() { throw 1 } })'), '{a: 1, "b-c": [null], f: ƒ f(), g: (getter)}');
check('an object on its own line', type('{ a: 1, b: { c: 2 } }'), '{a: 1, b: {c: 2}}');
check('bytes, sets, maps and instances', type('class P { x = 1 }; [new Uint8Array([7, 8]), new Set("ab"), new Map([["k", 1]]), new P()]'),
  '[Uint8Array(2) [7, 8], Set(2) {"a", "b"}, Map(1) {"k" => 1}, P {x: 1}]');
check('something that contains itself', type('const o = { n: 1 }; o.me = o; o'), '{n: 1, me: [circular]}');
check('long lists are cut short', type('Array(1005).fill(0)').endsWith(', 0, … 5 more]'), true);
check('a function shows its code', type('const f = (n) => n ^ 7; f'), '(n) => n ^ 7');
check('mistakes read like they do in the browser', type('nope', 'foo)', 'throw "x"'), "ReferenceError: nope is not defined\nSyntaxError: Unexpected token ')'\n\"x\"");
check('console.log', type('console.log("a", 1, ["b"]); 5'), 'a 1 ["b"]\n5');
check('a script that switches console.log off only silences itself', type('console.log = () => {}; console.log("no")', 'console.log("yes")'), 'undefined\nyes\nundefined');
check('endless printing is cut off', type('for (let i = 0; i < 5000; i++) console.log(i)').split('\n').length, 1001);

console.log('\n[4] what loading the output says is there');
check('top-level names, once each', prepareReplInput('var a = 1; var a = 2; const { b, c: [d] } = {}; function e(x) { var y }; class F {}; (function () { var g })()').names.join(), 'a,b,d,e,F');

console.log('\n[5] a script\'s own string decoder');
{
  const answers = [];
  const context = vm.createContext({ postMessage: (message) => answers.push(message) });
  vm.runInContext('globalThis.self = globalThis;', context);
  vm.runInContext(readFileSync(new URL('../src/workers/decoder.worker.js', import.meta.url), 'utf8'), context);
  context.onmessage({ data: { code: '(() => { const list = ["b", "a"]; list.push(list.shift()); return [list[0], list[1]]; })()' } });
  context.onmessage({ data: { code: '(() => { throw new TypeError("no luck"); })()' } });
  check('sends back the strings', answers[0].value.join(), 'a,b');
  check('or what went wrong', answers[1].error, 'no luck');
  const pipeline = readFileSync(new URL('../src/workers/pipeline.worker.ts', import.meta.url), 'utf8');
  check('never runs in the pipeline worker', /\beval\b|new Function/.test(pipeline), false);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
