// Checks the daily puzzles: the rules around days, streaks and sessions, that the site can open
// what daily-bot seals, and that every published file is well formed.
//
// Run with: node scripts/smoke-daily.mjs   (Node 22.18+ loads the .ts files directly)

import { existsSync, readFileSync } from 'node:fs';
import { parse } from '@babel/parser';
import { seal } from '../daily-bot/lib/puzzle.mjs';
import { dayKey, holdsPuzzle, parseCatalog, releasedBy } from '../src/utils/dailyCatalog.ts';
import { dailyStats, formatSolveTime, needsBrief, shareText, shouldKeepSession } from '../src/utils/dailyProgress.ts';
import { openVault } from '../src/utils/dailyVault.ts';

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) { console.log(`  PASS  ${name}`); pass++; }
  else { console.log(`  FAIL  ${name}  ${detail}`); fail++; }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const row = (id, date) => ({ id, date, title: `P${id}`, difficulty: 'easy', blurb: 'b' });

console.log('\n[1] days');
{
  const rows = [row(1, '2026-12-30'), row(2, '2026-12-31'), row(3, '2027-01-01')];
  check('local midnight decides the day', dayKey(new Date(2026, 11, 31, 23, 59, 59)) === '2026-12-31' && dayKey(new Date(2027, 0, 1)) === '2027-01-01');
  check('later puzzles stay hidden', releasedBy(rows, '2026-12-31').at(-1).id === 2);
  check('with nothing new, the last one stays', releasedBy(rows, '2027-02-10').at(-1).id === 3);
  check('bad rows are dropped, not fatal', parseCatalog({ puzzles: [rows[1], { id: 'x' }, null, rows[0]] }).map((r) => r.id).join() === '1,2');
}

console.log('\n[2] streaks');
{
  const rows = [1, 2, 3, 4, 5].map((n) => row(n, `2026-12-0${n}`));
  const day = { solvedAt: 1, onDay: true, tries: [], hints: 0 };
  const late = { solvedAt: 1, onDay: false, tries: [], hints: 0 };
  check('today still open keeps the streak', same(dailyStats(rows, { 3: day, 4: day }), { solved: 2, streak: 2, best: 2 }));
  check('today solved extends it', dailyStats(rows, { 3: day, 4: day, 5: day }).streak === 3);
  check('a missed day resets it', same(dailyStats(rows, { 1: day, 2: day, 4: day }), { solved: 3, streak: 1, best: 2 }));
  check('solving from the archive counts as solved, not towards the streak', same(dailyStats(rows, { 4: late }), { solved: 1, streak: 0, best: 0 }));
  check('days without a puzzle do not break it', dailyStats([row(1, '2026-12-01'), row(2, '2026-12-20')], { 1: day, 2: day }).streak === 2);
  check('nothing published', same(dailyStats([], {}), { solved: 0, streak: 0, best: 0 }));
}

console.log('\n[3] what the page opens with');
{
  const session = (puzzleId, renames = 0) => ({ puzzleId, renames: Array(renames).fill({}), annotations: [] });
  check('your own file always comes back', shouldKeepSession(session(null), 9, {}));
  check('an untouched older puzzle makes way', !shouldKeepSession(session(8), 9, {}));
  check('unfinished work on an older puzzle stays', shouldKeepSession(session(8, 2), 9, {}));
  check('a solved older puzzle makes way', !shouldKeepSession(session(8, 2), 9, { 8: { solvedAt: 1, tries: [], hints: 0 } }));
  check('no puzzle list, nothing to move on to', shouldKeepSession(session(8), undefined, {}));
  check('as a plain tool, an untouched puzzle makes way for an empty editor', !shouldKeepSession(session(8), 'empty', {}));
  check('as a plain tool, your own file and unfinished work still come back',
    shouldKeepSession(session(null), 'empty', {}) && shouldKeepSession(session(8, 2), 'empty', {}));
}

console.log('\n[3b] who gets the explanation');
{
  const p = { tries: [], hints: 0 };
  check('someone new to the puzzle', needsBrief(undefined) && needsBrief(p));
  check('not once they have seen it, started it or solved it',
    !needsBrief({ ...p, briefed: true }) && !needsBrief({ ...p, startedAt: 1 }) && !needsBrief({ ...p, solvedAt: 1 }));
}

console.log('\n[4] vault: sealed by the bot, opened by the site');
{
  const contents = { key: 'Grüße-42', technique: 't', writeup: 'w', source: 's', solver: 'x' };
  const exact = await seal(contents, 'OPEN-sesame', false);
  const folded = await seal(contents, 'OPEN-SESAME', true);
  check('the right key opens it', same(await openVault(exact, 'OPEN-sesame'), contents));
  check('spaces around it are fine', (await openVault(exact, '  OPEN-sesame ')) !== null);
  check('the wrong key does not', (await openVault(exact, 'open-sesame')) === null && (await openVault(exact, 'nope')) === null);
  check('case is ignored only when the puzzle ignores it', (await openVault(folded, 'open-Sesame')) !== null);
  check('an empty guess is not a guess', (await openVault(exact, '   ')) === null);
}

console.log('\n[5] result text');
{
  const p = { tries: ['a', 'b'], hints: 1, startedAt: 0 + 1, solvedAt: 14 * 60_000 + 1, onDay: true, key: 'SECRET' };
  const text = shareText(row(7, '2026-12-23'), p, 3, 'https://example.test');
  check('share text', text === 'JSDecloak #7 · P7 (easy)\n🟥🟥🟩💡 3 tries · 1 hint · 14 min\n🔥 3 in a row\nhttps://example.test/#7', `\n${text}`);
  check('share text never includes the key', !text.includes('SECRET'));
  check('long solves read well', formatSolveTime({ ...p, solvedAt: 130 * 60_000 + 1 }) === '2h 10m' && formatSolveTime({ ...p, solvedAt: 5000 }) === 'under a minute');
}

console.log('\n[6] published files');
{
  const dir = new URL('../public/daily/', import.meta.url);
  const raw = JSON.parse(readFileSync(new URL('index.json', dir), 'utf8'));
  const rows = parseCatalog(raw);
  check('every row is valid', rows.length === raw.puzzles.length);
  check('ids go up with the dates', rows.every((r, i) => i === 0 || r.id > rows[i - 1].id));
  check('one puzzle per day', new Set(rows.map((r) => r.date)).size === rows.length);
  const bad = [];
  for (const r of rows) {
    const file = new URL(`${String(r.id).padStart(4, '0')}.json`, dir);
    if (!existsSync(file)) { bad.push(`#${r.id} has no file`); continue; }
    const p = JSON.parse(readFileSync(file, 'utf8'));
    if (['id', 'date', 'title', 'difficulty', 'blurb'].some((k) => p[k] !== r[k])) bad.push(`#${r.id} differs from its row`);
    if (p.hints.length !== 3) bad.push(`#${r.id} needs 3 hints`);
    if (!holdsPuzzle(p.code, p) || holdsPuzzle('function mine() {}', p)) bad.push(`#${r.id} can't be recognised`);
    try { parse(p.code, { sourceType: 'script' }); } catch (e) { bad.push(`#${r.id} ${e.message}`); }
  }
  check(`${rows.length} puzzle files`, bad.length === 0, bad.join('; '));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
