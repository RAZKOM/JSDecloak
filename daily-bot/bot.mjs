/**
 * Keeps JSDecloak a few days ahead on puzzles.
 *
 *   node bot.mjs             write and publish whatever is missing
 *   node bot.mjs --dry-run   write one puzzle and save it here, without publishing
 *   node bot.mjs check       test the keys and the sandbox; costs nothing
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chooseIdea, writeBrief, writeFeedback } from './lib/brief.mjs';
import { Claude, explainApiError } from './lib/claude.mjs';
import { Repo } from './lib/github.mjs';
import { forgeInJail, runJailed } from './lib/jail.mjs';
import { buildPuzzle, serializePuzzle } from './lib/puzzle.mjs';
import { daysToFill, difficultyFor, localDay } from './lib/schedule.mjs';
import { checkTelegram, hasTelegram, tell } from './lib/telegram.mjs';

const {
  ANTHROPIC_API_KEY,
  GITHUB_TOKEN,
  DAILY_REPO = 'RAZKOM/JSDecloak',
  DAILY_BRANCH = 'main',
  DAILY_MODEL = 'claude-opus-5-6',
  DAILY_EFFORT = 'high',
  DAILY_ARCHIVE,
  GITHUB_API_URL = 'https://api.github.com',
} = process.env;

/** How many days ahead to stay, and so how long the bot can be down before the site runs out. */
const RUNWAY_DAYS = 4;
/** Limits on what one run can spend. A normal day is one puzzle and one or two calls. */
const MAX_PUZZLES = 3;
const MAX_CALLS = 6;
const DRAFTS_PER_IDEA = 3;

const here = path.dirname(fileURLToPath(import.meta.url));
const archiveDir = DAILY_ARCHIVE ?? path.join(here, 'archive');
const log = (line) => console.log(`${new Date().toLocaleString('sv-SE')}  ${line}`);
/** Problems quote keys and near misses. Whoever reads the log may want to play tomorrow. */
const withoutSpoilers = (problem) => problem.replace(/"(?:[^"\\]|\\.)*"/g, '"..."');

/** Everything about past puzzles, answers included. Stays on this machine. */
function readArchive() {
  mkdirSync(archiveDir, { recursive: true, mode: 0o700 });
  return readdirSync(archiveDir)
    .filter((name) => /^\d+\.json$/.test(name))
    .sort()
    .map((name) => JSON.parse(readFileSync(path.join(archiveDir, name), 'utf8')));
}

function saveToArchive(name, record) {
  writeFileSync(path.join(archiveDir, `${name}.json`), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
}

function findRepeats(draft, published, archive) {
  const same = (a, b) => a.trim().toUpperCase() === b.trim().toUpperCase();
  return [
    ...(published.some((p) => same(p.title, draft.title)) ? [`the title "${draft.title}" has been used`] : []),
    ...(archive.some((a) => same(a.key, draft.key)) ? ['that key has been used'] : []),
  ];
}

/** Asks Claude for a puzzle, tests it, and sends the failures back until it passes. */
async function writePuzzle({ claude, slot, published, archive, spend }) {
  while (spend.calls < MAX_CALLS) {
    const idea = chooseIdea(slot.difficulty, archive);
    log(`#${slot.id} for ${slot.date}, ${slot.difficulty}, set in ${idea.setting}`);
    const messages = [{ role: 'user', content: writeBrief({ ...slot, idea, published }) }];

    for (let n = 1; n <= DRAFTS_PER_IDEA && spend.calls < MAX_CALLS; n++) {
      spend.calls++;
      const reply = await claude.write(messages);
      spend.cost += reply.cost;
      if (reply.stop === 'refusal') {
        log(`  draft ${n}: declined by a safety classifier; trying another idea`);
        break;
      }
      if (!reply.draft) {
        log(`  draft ${n}: unusable reply (${reply.stop}); asking again`);
        continue;
      }
      const repeats = findRepeats(reply.draft, published, archive);
      const forged = repeats.length > 0
        ? { ok: false, problems: repeats }
        : await forgeInJail({ draft: reply.draft, difficulty: slot.difficulty, seed: slot.id * 1000 });
      if (forged.ok) {
        log(`  draft ${n}: "${reply.draft.title}" passed (${forged.stats.keysTried} wrong keys tried, ${forged.stats.bytes} bytes)`);
        return { draft: reply.draft, forged, idea, model: reply.model };
      }
      log(`  draft ${n}: "${reply.draft.title}" failed: ${forged.problems.map(withoutSpoilers).join(' | ')}`);
      // Append only: the API rejects a conversation whose earlier turns were edited.
      messages.push({ role: 'assistant', content: reply.content }, { role: 'user', content: writeFeedback(forged.problems) });
    }
  }
  throw new Error(`no usable puzzle after ${spend.calls} calls`);
}

/** The day of the newest puzzle on the site, as far as this run got. */
let publishedThrough = null;

async function run({ dryRun }) {
  const repo = new Repo({ repo: DAILY_REPO, branch: DAILY_BRANCH, token: GITHUB_TOKEN, api: GITHUB_API_URL });
  const claude = new Claude({ model: DAILY_MODEL, effort: DAILY_EFFORT });
  const published = await repo.readIndex(await repo.head());
  publishedThrough = published.at(-1)?.date;
  const today = localDay();
  const days = daysToFill(published, today, RUNWAY_DAYS);

  if (days.length === 0 && !dryRun) {
    log(`nothing to do: puzzles are published through ${published.at(-1).date}`);
    return;
  }

  const archive = readArchive();
  const spend = { calls: 0, cost: 0 };
  try {
    for (const date of dryRun ? [days[0] ?? today] : days.slice(0, MAX_PUZZLES)) {
      const slot = { id: (published.at(-1)?.id ?? 0) + 1, date, difficulty: difficultyFor(date) };
      const { draft, forged, idea, model } = await writePuzzle({ claude, slot, published, archive, spend });
      const puzzle = await buildPuzzle({ ...slot, draft, forged });
      const record = { ...slot, ...idea, model, ...draft, source: forged.source, cleaned: forged.cleaned };

      if (dryRun) {
        saveToArchive('dry-run', record);
        writeFileSync(path.join(archiveDir, 'dry-run.public.json'), serializePuzzle(puzzle));
        log(`dry run: saved to ${path.join(archiveDir, 'dry-run.json')}, not published`);
        return;
      }

      const sha = await repo.publish(puzzle);
      saveToArchive(String(slot.id).padStart(4, '0'), record);
      archive.push(record);
      published.push(puzzle);
      publishedThrough = date;
      log(`published #${slot.id} "${puzzle.title}" for ${date} as ${sha.slice(0, 7)}`);
    }
  } finally {
    if (spend.calls > 0) log(`${spend.calls} Claude call${spend.calls === 1 ? '' : 's'}, about $${spend.cost.toFixed(2)}`);
  }
}

async function check() {
  let failed = false;
  const step = async (name, action) => {
    try {
      console.log(`ok    ${name}: ${await action()}`);
    } catch (e) {
      failed = true;
      console.log(`FAIL  ${name}: ${explainApiError(e) ?? e.message}`);
    }
  };
  await step('sandbox', async () => {
    const report = JSON.parse(await runJailed(path.join(here, 'lib', 'jail-selftest.mjs'), '{}'));
    const { env, ...attempts } = report;
    const open = Object.keys(attempts).filter((name) => attempts[name] !== 'denied');
    if (open.length > 0 || env.some((name) => /KEY|TOKEN/.test(name))) throw new Error(`not sealed: ${open.join(', ') || 'secrets are visible'}`);
    return 'no network, files, processes or secrets inside';
  });
  await step('GitHub', async () => {
    const repo = new Repo({ repo: DAILY_REPO, branch: DAILY_BRANCH, token: GITHUB_TOKEN, api: GITHUB_API_URL });
    await repo.proveWriteAccess();
    const puzzles = await repo.readIndex(await repo.head());
    return `can write to ${DAILY_REPO}; puzzles are published through ${puzzles.at(-1).date}`;
  });
  await step('Claude', async () => `${await new Claude({ model: DAILY_MODEL, effort: DAILY_EFFORT }).check()} is available`);
  if (hasTelegram) {
    await step('Telegram', async () => {
      await checkTelegram();
      return 'can message you';
    });
  }
  process.exitCode = failed ? 1 : 0;
}

const missing = Object.entries({ ANTHROPIC_API_KEY, GITHUB_TOKEN }).filter(([, value]) => !value).map(([name]) => name);
if (missing.length > 0) {
  console.error(`Missing ${missing.join(' and ')}. Run setup.sh, or start with: node --env-file=secrets.env bot.mjs`);
  process.exit(1);
}

const args = process.argv.slice(2);
try {
  if (args.includes('check')) await check();
  else await run({ dryRun: args.includes('--dry-run') });
} catch (e) {
  const reason = explainApiError(e) ?? e.message;
  log(`stopped: ${reason}`);
  process.exitCode = 1;
  const runway = publishedThrough ? `\nThe site has puzzles through ${publishedThrough}.` : '';
  await tell(`⚠️ JSDecloak's puzzle bot stopped\n${reason}${runway}`).catch((problem) => log(problem.message));
}
