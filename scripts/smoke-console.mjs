// Checks the console tab: that lines build on each other like in the browser's own console, that
// Enter knows when code isn't finished, and that what gets printed reads well.
//
// Run with: node scripts/smoke-console.mjs   (Node 22.18+ loads the .ts files directly)

import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { completionTarget, prepareReplInput } from '../src/utils/replInput.ts';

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

/** A worker that has run some lines, and what it answers about code that's still being typed. */
function openForQuestions(lines, copy) {
  const answers = [];
  const listeners = {};
  const context = vm.createContext({
    postMessage: (message) => answers.push(message),
    addEventListener: (type, listener) => { listeners[type] = listener; },
    console: { log() {} },
    performance: { now: () => performance.now() },
    crypto: { getRandomValues: (list) => crypto.getRandomValues(list) },
    setTimeout: () => 7,
    clearTimeout() {},
  });
  vm.runInContext('globalThis.self = globalThis;', context);
  vm.runInContext(WORKER, context);
  if (copy !== undefined) listeners.message({ data: { copy } });
  for (const line of lines) listeners.message({ data: { code: prepareReplInput(line).code } });
  return (question) => {
    listeners.message({ data: { ask: 1, ...question } });
    return answers.at(-1);
  };
}

console.log('\n[5] what can come next');
{
  const target = (before) => {
    const { code, path } = completionTarget(before) ?? {};
    return path ? path.join('>') : code;
  };
  check('any name', target('1 + de'), '');
  check('after spreading dots too', target('[...li'), '');
  check('a property', target('print(list[0].na'), 'list>0');
  check('after a call', target('x = decode(1, "a.b").sp'), '(decode(1, "a.b"))');
  check('after brackets', target('(a + b).'), '((a + b))');
  check('after a chain over several lines', target('go(1)\n  .then(2)?.'), '(go(1)\n  .then(2))');
  check('only what belongs to the dot', target('if (ready) run(x); !list.'), 'list');
  check('not after a number', target('5.'), undefined);

  const ask = openForQuestions(['const secret = "abc"; function decode(index, key = 2) { return index; } class Box { open() {} }', 'let box = new Box(); box.size = 4']);
  const names = (path) => ask({ about: 'members', path }).members;
  const found = (list, name) => { const { level, type, note } = list.find((m) => m.name === name) ?? {}; return `${level} ${type} ${note}`; };
  check('variables, with their value', found(names([]), 'secret'), '0 value "abc"');
  check('functions, with their parameters', found(names([]), 'decode'), '0 function (index, key = 2)');
  check('classes', found(names([]), 'Box'), '0 class ');
  check('then what was already there', found(names([]), 'Array'), '1 class ');
  check('own properties before inherited ones', [found(names(['box']), 'size'), found(names(['box']), 'open')].join(), '0 value 4,1 function ()');
  check('of text', found(names(['secret']), 'charCodeAt'), '1 function ');
  check('no indexes', names(['secret']).some((m) => m.name === '0'), false);
}

console.log('\n[6] what a line would give');
{
  const path = (code) => JSON.stringify(prepareReplInput(code).path);
  check('looking something up', path('list[0].name["x y"]'), '["list","0","name","x y"]');
  check('anything else has to run', [path('a + 1'), path('f()'), path('a; b'), path('a = 1'), path('a[b]')].join(), 'null,null,null,null,null');

  const lines = [
    'let n = 0; const count = () => ++n; const later = { done: false }; setTimeout(() => { later.done = true; });',
    'const start = Date.now(); const lucky = Math.random() < 0.1; const roll = () => Math.floor(Math.random() * 6);',
    'const sly = { get peek() { n = 100; return n; } }',
  ];
  const real = openForQuestions(lines);
  const look = (...keys) => real({ about: 'value', path: keys }).text;
  check('a value', look('n'), '0');
  check('a built-in getter', openForQuestions(['const map = new Map([[1, 2]])'])({ about: 'value', path: ['map', 'size'] }).text, '1');
  check('a getter of the script has to run', `${real({ about: 'value', path: ['sly', 'peek'] }).hasToRun} ${look('n')}`, 'true 0');
  check('something that is not there', look('nope'), undefined);
  const long = openForQuestions(['const long = "x".repeat(2e6); const list = Array(5e5).fill(long)']);
  check('huge values are cut short', ['long', 'list'].map((name) => long({ about: 'value', path: [name] }).text.length).join(), '500,500');

  const inBoth = (code) => {
    const [one, other] = [0, 1].map((copy) => openForQuestions(lines, copy)({ about: 'value', code: prepareReplInput(code).code }).text);
    return one === other ? one : 'they differ';
  };
  check('a call', inBoth('count() + 1'), '2');
  check('a function, in short', inBoth('count'), 'ƒ count()');
  check('code that throws', inBoth('count.x.y'), undefined);
  const coin = 'crypto.getRandomValues(new Uint8Array(1))[0] < 128';
  for (const code of ['Date.now()', 'new Date().getFullYear()', 'Date()', 'Math.random() < 0.5', coin, 'start', 'lucky', 'roll()', 'later.done', 'setTimeout(count)']) {
    check(`nothing certain: ${code}`, inBoth(code), 'they differ');
  }
  check('a fixed date is certain', inBoth('new Date(2026, 0, 5).getDate() + Date.UTC(1970, 0, 1)'), '5');
  check('so is a timer that was cancelled', [0, 1].map((copy) => (
    openForQuestions(['let runs = 0; clearTimeout(setTimeout(() => { runs++; }))'], copy)({ about: 'value', code: 'runs + 1' }).text
  )).join(), '1,1');
}

console.log('\n[7] looking at a value never runs the script\'s code');
{
  // Each of these counts how often something of the script's was called.
  const scripts = {
    'a proxy': 'const it = new Proxy({ a: 1 }, new Proxy({}, { get: () => (...args) => { calls++; return Reflect.get(...args); } }))',
    'a proxy that can be revoked': 'const it = Proxy.revocable({ a: 1 }, { ownKeys() { calls++; return []; }, getPrototypeOf() { calls++; return null; } }).proxy',
    'something that inherits from a proxy': 'const it = Object.create(new Proxy({}, { get() { calls++; }, has() { calls++; }, getOwnPropertyDescriptor() { calls++; } }))',
    'a regular expression with its own toString': 'const it = /x/; it.toString = () => { calls++; return ""; }',
    'a class with its own name': 'class Named { static get name() { calls++; return "x"; } } const it = new Named()',
    'an error with its own message': 'const it = new Error(); Object.defineProperty(it, "message", { get() { calls++; return "x"; } })',
    'a list with a getter': 'const it = []; Object.defineProperty(it, 0, { enumerable: true, get() { calls++; return 1; } })',
    'a getter bound to something': 'const it = Object.defineProperty({}, "a", { get: function () { calls++; }.bind(null) })',
    'built-in methods that were replaced': `const it = { a: [1, 'b'] };
      for (const holder of [Array.prototype, String.prototype, RegExp.prototype, Map.prototype, Function.prototype, Object, JSON]) {
        for (const name of ['push', 'join', 'map', 'slice', 'includes', 'replace', 'trim', 'test', 'exec', 'has', 'set', 'toString', 'keys', 'getPrototypeOf', 'stringify']) {
          const was = holder[name];
          if (Object.prototype.hasOwnProperty.call(holder, name)) holder[name] = function () { calls++; return Reflect.apply(was, this, arguments); };
        }
      }`,
  };
  for (const [name, script] of Object.entries(scripts)) {
    const ask = openForQuestions([`let calls = 0; ${script}; calls = 0`]);
    for (const path of [[], ['it'], ['it', 'a']]) {
      for (const about of ['members', 'value']) ask({ about, path });
    }
    check(name, ask({ about: 'value', path: ['calls'] }).text, '0');
  }
  check('what a proxy shows', type('new Proxy({ a: 1 }, {})', 'new Proxy([1, 2], {})', '({ p: new Proxy(function f() {}, {}) })'), 'Proxy {a: 1}\nProxy [1, 2]\n{p: Proxy ƒ f()}');
  check('printing still works when push is being watched', type(
    'const { push } = Array.prototype; Array.prototype.push = function (...values) { console.log("push", ...values); return push.apply(this, values); }; 0',
    '[[1], { a: "b" }]', '[].push(5)',
  ), '0\n[[1], {a: "b"}]\npush 5\n1');
  check('something that only looks like a date', type('Object.create(Date.prototype)', 'Object.create(Map.prototype)'), 'Date {}\nMap {}');
}

console.log('\n[8] a script\'s own string decoder');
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
