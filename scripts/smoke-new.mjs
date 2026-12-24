// Smoke test for the new features:
//   - scopePath derivation
//   - scope-aware renameBinding + renameMap replay
//   - annotation key migration
//   - project file shape validation
//
// Run with: node scripts/smoke-new.mjs
// Uses jiti to load TS source directly.

import { createJiti } from 'jiti';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import jsBeautify from 'js-beautify';
import { webcrack } from 'webcrack';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const jiti = createJiti(__dirname, { interopDefault: true });

const { renameBinding, listBindings, repeatRenames, batchRenameBindings } = await jiti.import(
  '../src/utils/rename.ts',
);
const { upsertAnnotation, migrateAnnotationOnRename, findAnnotation } = await jiti.import(
  '../src/utils/annotations.ts',
);
const { isProjectFile, normalizeProject, buildProjectFile } = await jiti.import(
  '../src/utils/projectFile.ts',
);
const { isSameScript } = await jiti.import('../src/utils/sameScript.ts');

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) { console.log(`  PASS  ${name}`); pass++; }
  else { console.log(`  FAIL  ${name}  ${detail}`); fail++; }
}

// --- 1. scopePath shows up on listBindings ---
console.log('\n[1] listBindings exposes scopePath');
{
  const src = `
    function outer(a) {
      var x = 1;
      function inner(b) {
        var x = 2;
        return x + b;
      }
      return inner(a);
    }
  `;
  const bindings = listBindings(src);
  const xs = bindings.filter((b) => b.name === 'x');
  check('two x bindings found', xs.length === 2, `got ${xs.length}`);
  const distinctPaths = new Set(xs.map((b) => b.scopePath));
  check('two distinct scope paths for x', distinctPaths.size === 2, `paths=${[...distinctPaths]}`);
  check('inner scopePath contains FunctionDeclaration[inner]',
    xs.some((b) => b.scopePath.includes('FunctionDeclaration[inner]')));
}

// --- 2. renameBinding with scopePath only touches that scope ---
console.log('\n[2] scope-targeted renameBinding isolates the right binding');
{
  const src = `
function outer(a) {
  var x = 1;
  function inner(b) {
    var x = 2;
    return x + b;
  }
  return x + inner(a);
}`;
  const bindings = listBindings(src);
  const innerX = bindings.find((b) => b.name === 'x' && b.scopePath.includes('FunctionDeclaration[inner]'));
  check('found inner x', !!innerX);

  const res = renameBinding(src, 'x', 'innerX', undefined, innerX.scopePath);
  check('rename succeeded', !res.error, res.error);
  check('output still has plain x (outer untouched)', /var x = 1/.test(res.code));
  check('output renamed inner x', /var innerX = 2/.test(res.code));
  check('inner return uses innerX', /return innerX \+ b/.test(res.code));
  check('outer return still uses x', /return x \+ inner/.test(res.code));
  check('renameBinding returned scopePath', res.scopePath === innerX.scopePath);
}

// --- 3. replayRenameMap survives a re-format ---
console.log('\n[3] a rename map with scopes');
{
  const src1 = `function outer(a) { var x = 1; function inner(b) { var x = 2; return x + b; } return x + inner(a); }`;
  // Same logical code, slightly different formatting / line layout.
  const src2 = `
    function outer(a) {
      var x = 1;
      function inner(b) {
        var x = 2;
        return x + b;
      }
      return x + inner(a);
    }
  `;

  const bindings1 = listBindings(src1);
  const innerXPath = bindings1.find((b) => b.name === 'x' && b.scopePath.includes('FunctionDeclaration[inner]')).scopePath;
  const outerXPath = bindings1.find((b) => b.name === 'x' && !b.scopePath.includes('FunctionDeclaration[inner]')).scopePath;

  const map = [
    { from: 'x', to: 'innerX', scopePath: innerXPath },
    { from: 'x', to: 'outerX', scopePath: outerXPath },
  ];
  const report = batchRenameBindings(src2, map);
  check('both entries applied', report.applied.length === 2, `applied=${report.applied.length}, skipped=${report.skipped.length}`);
  check('outer x renamed', /var outerX = 1/.test(report.code));
  check('inner x renamed', /var innerX = 2/.test(report.code));
}

// --- 4. legacy {from: to} replay still works via fallback ---
console.log('\n[4] a rename map from before it had scopes');
{
  const src = `function foo(_0xa1b2) { return _0xa1b2 * 2; }`;
  const report = batchRenameBindings(src, [{ from: '_0xa1b2', to: 'x' }]);
  check('applied 1', report.applied.length === 1);
  check('output renamed', /\(x\)/.test(report.code) && /return x \* 2/.test(report.code));
}

// --- 5. annotations: upsert, key by name+scopePath ---
console.log('\n[5] class declarations are queued once');
{
  const src = `class _0x1448da { constructor(){} } const _0x14d470 = new _0x1448da();`;
  const classes = listBindings(src).filter((b) => b.name === '_0x1448da' && b.kind === 'class');
  check('one class binding found', classes.length === 1, `got ${classes.length}`);
  check('class binding is the outer binding', classes[0]?.scopePath === 'Program', classes[0]?.scopePath);

  const result = batchRenameBindings(src, [
    { from: '_0x1448da', to: 'class1', scopePath: 'Program' },
    { from: '_0x1448da', to: 'class2', scopePath: 'Program>ClassDeclaration[_0x1448da]' },
  ]);
  check('stale duplicate class op skipped', result.applied.length === 1 && result.skipped.length === 1,
    `applied=${result.applied.length}, skipped=${result.skipped.length}`);
  check('constructor uses renamed class', /new class1\(\)/.test(result.code));
  check('class declaration matches constructor', /class class1/.test(result.code) && !/class class2/.test(result.code));
}

// --- 6. annotations: upsert, key by name+scopePath ---
console.log('\n[6] annotation store');
{
  let anns = [];
  anns = upsertAnnotation(anns, { name: 'x', scopePath: 'A', note: 'outer', ts: 1 });
  anns = upsertAnnotation(anns, { name: 'x', scopePath: 'B', note: 'inner', ts: 2 });
  check('two annotations stored', anns.length === 2);
  check('find by (name, scopePath) returns correct one',
    findAnnotation(anns, 'x', 'A').note === 'outer' && findAnnotation(anns, 'x', 'B').note === 'inner');

  // Empty note removes it.
  anns = upsertAnnotation(anns, { name: 'x', scopePath: 'A', note: '   ', ts: 3 });
  check('empty note removes annotation', anns.length === 1 && !findAnnotation(anns, 'x', 'A'));
}

// --- 7. annotation migrates on rename ---
console.log('\n[7] annotation migrates on rename');
{
  let anns = [
    { name: '_0xa1b2', scopePath: 'Program>FunctionDeclaration[foo]', note: 'the decoder', ts: 1 },
    { name: '_0xa1b2', scopePath: 'Program>FunctionDeclaration[bar]', note: 'unrelated', ts: 2 },
  ];
  anns = migrateAnnotationOnRename(anns, '_0xa1b2', 'decode', 'Program>FunctionDeclaration[foo]');
  check('renamed entry is now under new name', !!findAnnotation(anns, 'decode', 'Program>FunctionDeclaration[foo]'));
  check('other-scope annotation untouched', !!findAnnotation(anns, '_0xa1b2', 'Program>FunctionDeclaration[bar]'));
  check('total count unchanged', anns.length === 2);
}

// --- 8. project file validation ---
console.log('\n[8] project file validation');
{
  const cfg = { steps: [], engine: 'none', printWidth: 100, indentSize: 2, parseJsx: false, parseTypescript: false, includeAstTree: true, wakaruAggressive: false };
  const proj = buildProjectFile({ fileName: 'a.js', input: 'x', output: 'y', config: cfg, renames: [], annotations: [] });
  check('built project validates', isProjectFile(proj));
  check('kind is jsdecloak-project', proj.kind === 'jsdecloak-project');
  check('version is 1', proj.version === 1);

  check('rejects bad shape', !isProjectFile({ kind: 'something-else' }));
  check('rejects non-object', !isProjectFile(null) && !isProjectFile('hello'));

  // normalize survives missing optional fields
  const trimmed = { kind: 'jsdecloak-project', version: 1, input: '', output: '', config: cfg, renames: [], annotations: [] };
  const norm = normalizeProject(trimmed);
  check('normalize fills fileName=null', norm.fileName === null);
}

// --- 9. scopes that look alike ---
console.log('\n[9] look-alike scopes are told apart');
{
  const src = `const f = (a) => a + 1;\nconst g = (a) => a * 2;\nconst h = (a) => a - 3;`;
  const params = listBindings(src).filter((b) => b.name === 'a');
  check('three parameters listed', params.length === 3, `got ${params.length}`);
  check('each with a path of its own', new Set(params.map((b) => b.scopePath)).size === 3, params.map((b) => b.scopePath).join(' '));
  const [, second] = params;
  const { line, column, scopePath } = second;
  const wanted = `const f = (a) => a + 1;\nconst g = (count) => count * 2;\nconst h = (a) => a - 3;`;
  const queued = batchRenameBindings(src, [{ from: 'a', to: 'count', scopePath, position: { line, column } }]);
  check('the queue renames the one it shows', queued.code === wanted, queued.code);
  check('and so does a rename map', batchRenameBindings(src, [{ from: 'a', to: 'count', scopePath }]).code === wanted);
  const old = batchRenameBindings(src, [{ from: 'a', to: 'count', scopePath: 'Program>Arrow<init>' }]);
  check('a path from before the numbers means the first', /f = \(count\)/.test(old.code), old.code);
  const vague = batchRenameBindings(src, [{ from: 'a', to: 'count' }]);
  check('without a path it does not guess', vague.applied.length === 0 && /any of 3/.test(vague.skipped[0].reason), vague.skipped[0]?.reason);
  const named = renameBinding('function e(e) { return e; }\ne(1);', 'e', 'same', { line: 1, column: 9 });
  check('a function named like its parameter', named.code === 'function same(e) {return e;}\nsame(1);', named.code);
}

// --- 10. renames that would change what the code does ---
console.log('\n[10] unsafe renames are refused');
{
  const refused = (name, src, from, to, reason) => {
    const r = batchRenameBindings(src, [{ from, to }]);
    check(name, r.applied.length === 0 && r.code === src && reason.test(r.skipped[0].reason), r.skipped[0]?.reason ?? r.code);
  };
  refused('a name in the same scope', 'let a = 1;\nlet total = 2;', 'a', 'total', /already used here, on line 2/);
  refused('a name closer to where it is used', 'let a = 1;\nfunction f(total) { return a + total; }', 'a', 'total', /on line 2/);
  refused('a name from further out', 'let total = 1;\nfunction f(a) { return a + total; }', 'a', 'total', /on line 2/);
  refused('a global the code uses', 'function f(a) { return a + document.title; }', 'a', 'document', /already used/);
  refused('a global the code sets', 'function f(a) { counter = a; }', 'a', 'counter', /already used/);
  refused('a reserved word', 'let a = 1;', 'a', 'class', /reserved word/);
  refused('not a name', 'let a = 1;', 'a', 'two words', /not a valid name/);
  const free = batchRenameBindings('let a = 1;\nfunction f(total) { return total; }', [{ from: 'a', to: 'total' }]);
  check('a name that never gets in the way is fine', free.applied.length === 1, free.skipped[0]?.reason);
  const mixed = batchRenameBindings('let a = 1, b = 2, total = 3;', [{ from: 'a', to: 'total' }, { from: 'b', to: 'count' }]);
  check('one refusal does not stop the rest', mixed.code === 'let a = 1,count = 2,total = 3;', mixed.code);
}

// --- 11. class members ---
console.log('\n[11] class members are renamed everywhere or not at all');
{
  const src = 'class Q { constructor() { this._0x1a2b = []; } _0x2b3c(e) { this._0x1a2b.push(e); } }\nconst q = new Q();\nq._0x2b3c(4);\nconst { _0x1a2b: list } = q;';
  const all = batchRenameBindings(src, [{ from: '_0x2b3c', to: 'add' }, { from: '_0x1a2b', to: 'items' }]);
  check('a generated name changes outside the class too', !/_0x/.test(all.code) && /q\.add\(4\)/.test(all.code) && /\{ items: list \}/.test(all.code), all.code);
  const plain = src.replaceAll('_0x2b3c', 'e2');
  const { applied, skipped } = batchRenameBindings(plain, [{ from: 'e2', to: 'add', position: { line: 1, column: 47 } }]);
  check('an ordinary name used outside is refused', applied.length === 0 && /outside its class, on line 3/.test(skipped[0].reason), skipped[0]?.reason);
  check('and the queue does not offer it', !listBindings(plain).some((b) => b.name === 'e2'));
  const field = batchRenameBindings('class Q { n = 5; get() { return this.n; } }', [{ from: 'n', to: 'size' }]);
  check('a field changes along with its uses', field.code === 'class Q {size = 5;get() {return this.size;}}', field.code);
  const clash = batchRenameBindings('class Q { a() { return this.b(); } b() {} }', [{ from: 'a', to: 'b' }]);
  check('two members cannot share a name', clash.applied.length === 0, clash.code);
  const family = batchRenameBindings('class A { go() { return this.x(); } x() {} }\nclass B extends A { x() { return 2; } }', [{ from: 'x', to: 'step' }]);
  check('an override stays an override', (family.code.match(/step/g) ?? []).length === 3, family.code);
}

// --- 12. exports ---
console.log('\n[12] exported names stay the same');
{
  const r = batchRenameBindings('export const a = 1, b = a;\nexport default function f() {}', [{ from: 'a', to: 'one' }, { from: 'f', to: 'main' }]);
  check('export { one as a, b }', /const one = 1,b = one;export \{ one as a, b \};/.test(r.code), r.code);
  check('a default export only changes inside', /export default function main\(\)/.test(r.code), r.code);
}

// --- 13. running the pipeline again ---
console.log('\n[13] renames can be repeated on fresh output');
{
  const fresh = 'function _0xf1(_0xa2) {\n  return (_0xb3) => _0xb3 + _0xa2;\n}\nconst _0xc4 = [1].map((_0xb3) => _0xb3);\n_0xf1(_0xc4);';
  const list = [];
  let code = fresh;
  for (const [from, to] of [['_0xf1', 'adder'], ['_0xa2', 'step'], ['_0xc4', 'values'], ['step', 'amount']]) {
    const { applied, code: next } = batchRenameBindings(code, [{ from, to }]);
    list.push(...applied);
    code = next;
  }
  const again = repeatRenames(fresh, list);
  check('one by one or all at once, same code', again.code === code && again.skipped.length === 0, again.code);
  check('a list survives being saved', repeatRenames(fresh, JSON.parse(JSON.stringify(list))).code === code);
  const twice = repeatRenames('let a = 1;', [{ from: 'a', to: 'old', scopePath: 'Program' }, { from: 'a', to: 'newer', scopePath: 'Program' }]);
  check('the last name given to something counts', twice.code === 'let newer = 1;', twice.code);
}

// --- 14. telling scripts apart ---
console.log('\n[14] the same script or another one');
{
  const read = (id) => JSON.parse(readFileSync(new URL(`../public/daily/${id}.json`, import.meta.url), 'utf8')).code;
  const [one, two] = [read('0001'), read('0002')];
  check('reformatted', isSameScript(one, jsBeautify.js_beautify(one)));
  check('with a part taken out', isSameScript(one, one.slice(0, one.length / 2)));
  check('with something added', isSameScript(one, `console.log('start');\n${one}\n${two}`));
  check('another script', !isSameScript(one, two) && !isSameScript(two, one));
}

// --- 15. nothing breaks when everything is renamed ---
console.log('\n[15] every published puzzle still works after renaming everything in it');
{
  const run = (code) => {
    const printed = [];
    vm.runInNewContext(code, { console: { log: (...args) => printed.push(args.join(' ')) } }, { timeout: 5_000 });
    return printed.join('\n');
  };
  const folder = new URL('../public/daily/', import.meta.url);
  const puzzles = readdirSync(folder).filter((name) => /^\d+\.json$/.test(name));
  const broken = [];
  for (const name of puzzles) {
    const { code } = JSON.parse(readFileSync(new URL(name, folder), 'utf8'));
    const cleaned = (await webcrack(code, { sandbox: async (decoder) => (0, eval)(decoder) })).code;
    const everything = listBindings(cleaned).map(({ name: from, scopePath, line, column }, i) => ({ from, to: `renamed${i}`, scopePath, position: { line, column } }));
    const { code: renamed, skipped } = batchRenameBindings(cleaned, everything);
    if (skipped.length > 0 || run(renamed) !== run(cleaned)) broken.push(name);
  }
  check(`${puzzles.length} puzzles`, broken.length === 0, broken.join(' '));
}

console.log(`\n${pass} passed · ${fail} failed`);
if (fail > 0) process.exit(1);
