import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXAMPLE, SYSTEM } from '../lib/brief.mjs';
import { forgeInJail, runJailed } from '../lib/jail.mjs';
import { screen } from '../lib/screen.mjs';

const GOOD = {
  title: 'Test Lock',
  blurb: 'A lock for testing locks.',
  technique: 'position XOR',
  key: 'OPEN-SESAME',
  source: `
const PINS = __PINS__;
function validate(key) {
  if (key.length !== PINS.length) return false;
  for (let i = 0; i < key.length; i++) {
    if ((key.charCodeAt(i) ^ (i * 5 + 3)) !== PINS[i]) return false;
  }
  return true;
}
for (const guess of ['knock knock', 'please']) console.log(guess, validate(guess) ? 'click' : 'rattle rattle');
`,
  encode: 'function encode(key) { return { PINS: [...key].map((c, i) => c.charCodeAt(0) ^ (i * 5 + 3)) }; }',
  solve: 'function solve(data) { return data.PINS.map((p, i) => String.fromCharCode(p ^ (i * 5 + 3))).join(""); }',
  wrongKeys: ['please', 'OPEN-SESAMI'],
  hints: ['Look at the list.', 'XOR is its own inverse.', 'XOR each number with position times five plus three.'],
  writeup: 'Each character is XORed with a number made from its position. Do it again to undo it.',
};
const forge = (changes = {}, difficulty = 'easy') => forgeInJail({ draft: { ...GOOD, ...changes }, difficulty, seed: 7 });
const rejects = async (changes, pattern) => {
  const result = await forge(changes);
  assert.equal(result.ok, false, 'expected a rejection');
  assert.match(result.problems.join('\n'), pattern);
};

test('a sound puzzle passes at every difficulty', { concurrency: true }, async (t) => {
  await Promise.all(['easy', 'medium', 'hard'].map((d) => t.test(d, async () => {
    const result = await forge({}, d);
    assert.deepEqual(result.problems, undefined);
    assert.equal(result.stats.preset, d);
    assert.equal(result.foldCase, false);
    assert.ok(!result.code.includes('OPEN'));
    assert.ok(!/debugger/.test(result.code));
  })));
});

test('the example in the prompt follows its own rules', async () => {
  const result = await forgeInJail({ draft: EXAMPLE, difficulty: 'easy', seed: 1 });
  assert.deepEqual(result.problems, undefined);
  assert.ok(SYSTEM.includes(EXAMPLE.source));
});

test('rejects keys that are not unique', { concurrency: true }, async (t) => {
  const withCheck = (body, encode) => ({
    source: `const SUM = __SUM__;\nfunction validate(key) { ${body} }\nconsole.log(validate('rattle'));`,
    encode: `function encode(key) { ${encode} }`,
  });
  await t.test('a sum of character codes', () => rejects(withCheck(
    'let n = 0; for (const c of key) n += c.charCodeAt(0); return key.length === 11 && n === SUM;',
    'let n = 0; for (const c of key) n += c.charCodeAt(0); return { SUM: n };',
  ), /also accepts/));
  await t.test('an XOR checksum', () => rejects(withCheck(
    'let n = 0; for (const c of key) n ^= c.charCodeAt(0); return key.length === 11 && n === SUM;',
    'let n = 0; for (const c of key) n ^= c.charCodeAt(0); return { SUM: n };',
  ), /also accepts/));
  await t.test('trailing characters ignored', () => rejects({
    source: GOOD.source.replace('if (key.length !== PINS.length) return false;', '').replace('i < key.length', 'i < PINS.length'),
  }, /also accepts/));
});

test('accepts a case-insensitive check and says so', async () => {
  const result = await forge({ source: GOOD.source.replace('if (key.length', 'key = key.toUpperCase();\n  if (key.length') });
  assert.deepEqual(result.problems, undefined);
  assert.equal(result.foldCase, true);
});

test('rejects puzzles that give the key away or cannot be solved', { concurrency: true }, async (t) => {
  await t.test('key in plain text', () => rejects({
    source: "const PINS = __PINS__;\nfunction validate(key) { return key === PINS; }",
    encode: 'function encode(key) { return { PINS: key }; }',
  }, /plain string/));
  await t.test('raw character codes', () => rejects({
    source: "const PINS = __PINS__;\nfunction validate(key) { return key.length === PINS.length && PINS.every((p, i) => p === key.charCodeAt(i)); }",
    encode: 'function encode(key) { return { PINS: [...key].map((c) => c.charCodeAt(0)) }; }',
  }, /raw character codes/));
  await t.test('hint names a word of the key', () => rejects({ hints: ['Say sesame.', 'b', 'c'] }, /hint 1 gives away/));
  await t.test('solver with the key written in', () => rejects({ solve: "function solve() { return 'OPEN-SESAME'; }" }, /has the key written into it/));
  await t.test('solver that does not work', () => rejects({ solve: "function solve(data) { return 'nope' + data.PINS.length; }" }, /instead of the key/));
  await t.test('wrong constants', () => rejects({ encode: 'function encode(key) { return { PINS: [...key].map(() => 1) }; }' }, /instead of true/));
  await t.test('unfilled placeholder', () => rejects({ encode: 'function encode() { return { OTHER: 1 }; }' }, /no such constant/));
  await t.test('validate that throws', () => rejects({
    source: GOOD.source.replace('if (key.length !== PINS.length) return false;', "if (key === '') throw new TypeError('empty');\n  if (key.length !== PINS.length) return false;"),
  }, /must return false for any wrong key/));
  await t.test('a hidden way to run text as code', () => rejects({
    source: `${GOOD.source}\nconst escape = []['const' + 'ructor']['const' + 'ructor']('return 1')();`,
  }, /Code generation from strings disallowed/));
  await t.test('endless loop', () => rejects({ source: GOOD.source.replace('return true;', 'while (true) {}') }, /timed out/));
});

test('the screen blocks every way out of plain computation', () => {
  const blocked = {
    'fetch("/x")': /`fetch` is not defined here/,
    'const w = window;': /`window`/,
    'const g = globalThis;': /`globalThis`/,
    'eval("1")': /`eval`/,
    'const f = Function;': /`Function`/,
    'setTimeout(() => 1, 5);': /`setTimeout`/,
    'const d = new Date();': /`Date`/,
    'document.cookie;': /`document`/,
    'const n = Math.random();': /`random`/,
    '[].constructor;': /`constructor`/,
    '[]["constructor"];': /`constructor`/,
    'const { constructor: C } = [];': /`constructor`/,
    'const p = {}.__proto__;': /`__proto__`/,
    'import("x");': /import\(\)/,
    'function f() { return this; }': /`this`/,
    'const t = this;': /`this`/,
    'async function f() {}': /async/,
    'debugger;': /debugger/,
    'with ({}) {}': /with/,
    'console.table([]);': /console\.log/,
    'leaked = 1;': /`leaked`/,
    'const u = "https://example.com";': /links/,
    'const s = `see www.example.com`;': /links/,
    'let let = 1;': /does not parse/,
  };
  for (const [code, pattern] of Object.entries(blocked)) {
    assert.match(screen(code, 'source').join('\n'), pattern, code);
  }
  assert.deepEqual(screen(GOOD.source, 'source'), []);
  assert.deepEqual(screen('class A { constructor() { this.x = 1; } }', 'source'), []);
});

test('the jail has no secrets, files, processes or network', async () => {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'jail-selftest.mjs');
  process.env.ANTHROPIC_API_KEY = 'must-not-leak';
  const report = JSON.parse(await runJailed(script, '{}'));
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal(report.env.includes('ANTHROPIC_API_KEY'), false);
  assert.deepEqual([report.readSecrets, report.readHome, report.write, report.spawn], Array(4).fill('denied'));
  if (Number(process.versions.node.split('.')[0]) >= 25) assert.equal(report.network, 'denied');
});
