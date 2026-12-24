/**
 * Tells you on Telegram how each deploy of the site went, whether you pushed it or the daily bot
 * did. Runs every few minutes, and deploys.json remembers which ones it has dealt with.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Repo } from './lib/github.mjs';
import { hasTelegram, tell } from './lib/telegram.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const {
  GITHUB_TOKEN,
  DAILY_REPO = 'RAZKOM/JSDecloak',
  DAILY_BRANCH = 'main',
  GITHUB_API_URL = 'https://api.github.com',
  DEPLOYS_FILE = path.join(here, 'deploys.json'),
} = process.env;
const log = (line) => console.log(`${new Date().toLocaleString('sv-SE')}  ${line}`);

/** Running a failed deploy again from GitHub keeps its id. */
const keyOf = (run) => `${run.id}.${run.run_attempt}`;

async function report(run) {
  const [title] = (run.head_commit?.message ?? run.display_title).split('\n');
  if (run.conclusion === 'success') await tell(`✅ JSDecloak is live\n${title}`, { quiet: true });
  // A newer push replaces a deploy that's still going, and gets a message of its own.
  else if (run.conclusion !== 'cancelled') await tell(`❌ JSDecloak didn't deploy\n${title}\n${run.html_url}`);
  log(`${run.conclusion}: ${title}`);
}

if (!hasTelegram) {
  log('nothing to do: there is no telegram.env');
  process.exit();
}
try {
  const repo = new Repo({ repo: DAILY_REPO, branch: DAILY_BRANCH, token: GITHUB_TOKEN, api: GITHUB_API_URL });
  const finished = (await repo.deploys()).filter((run) => run.status === 'completed').reverse();
  // The first time, everything so far is old news.
  const known = existsSync(DEPLOYS_FILE) ? JSON.parse(readFileSync(DEPLOYS_FILE, 'utf8')) : finished.map(keyOf);
  const save = () => writeFileSync(DEPLOYS_FILE, JSON.stringify(known.slice(-50)));
  save();
  for (const run of finished) {
    if (known.includes(keyOf(run))) continue;
    await report(run);
    known.push(keyOf(run));
    save();
  }
} catch (e) {
  log(`will try again: ${e.message}`);
  process.exitCode = 1;
}
