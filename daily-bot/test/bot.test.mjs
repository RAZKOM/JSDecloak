/** Runs the real bot.mjs against stand-ins for the Claude and GitHub APIs. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { serializeIndex } from '../lib/puzzle.mjs';
import { addDays, daysToFill, difficultyFor, localDay } from '../lib/schedule.mjs';

const bot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bot.mjs');
const today = localDay();

const GOOD = {
  title: 'Test Lock',
  blurb: 'A lock for testing locks.',
  technique: 'position XOR',
  key: 'OPEN-SESAME',
  source: `const PINS = __PINS__;
function validate(key) {
  if (key.length !== PINS.length) return false;
  for (let i = 0; i < key.length; i++) if ((key.charCodeAt(i) ^ (i * 5 + 3)) !== PINS[i]) return false;
  return true;
}
console.log(validate('please') ? 'click' : 'rattle');`,
  encode: 'function encode(key) { return { PINS: [...key].map((c, i) => c.charCodeAt(0) ^ (i * 5 + 3)) }; }',
  solve: 'function solve(data) { return data.PINS.map((p, i) => String.fromCharCode(p ^ (i * 5 + 3))).join(""); }',
  wrongKeys: ['please'],
  hints: ['Look at the list.', 'XOR is its own inverse.', 'XOR with position times five plus three.'],
  writeup: 'Each character is XORed with a number made from its position. Do it again to undo it.',
};
const TOO_LOOSE = { ...GOOD, title: 'Loose Lock', source: GOOD.source.replace('if (key.length !== PINS.length) return false;', '').replace('i < key.length', 'i < PINS.length') };

const answer = (draft) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(draft) }] });
const refusal = { stop_reason: 'refusal', content: [] };

async function listen(handler) {
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    handler({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null }, res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

function claudeServer(replies) {
  const requests = [];
  return listen((req, res) => {
    requests.push(req);
    const reply = replies.shift();
    if (!reply || reply.error) {
      res.writeHead(reply?.error ?? 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5000, output_tokens: 1 } };
    send('message_start', { message });
    reply.content.forEach((block, index) => {
      send('content_block_start', { index, content_block: { type: 'text', text: '' } });
      for (let i = 0; i < block.text.length; i += 400) send('content_block_delta', { index, delta: { type: 'text_delta', text: block.text.slice(i, i + 400) } });
      send('content_block_stop', { index });
    });
    send('message_delta', { delta: { stop_reason: reply.stop_reason, stop_sequence: null }, usage: { output_tokens: 6000 } });
    send('message_stop', {});
    res.end();
  }).then((server) => ({ ...server, requests }));
}

function githubServer(puzzles, { pushInBetween = false } = {}) {
  const state = { head: 'c0', index: puzzles, commits: { c0: { tree: 't0' } }, trees: {}, blobs: 0, writes: [], n: 0 };
  return listen((req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const route = `${req.method} ${req.url.replace('/repos/RAZKOM/JSDecloak', '').split('?')[0]}`;
    if (req.headers.authorization !== 'Bearer gh-test') return reply(401, { message: 'Bad credentials' });
    if (route === 'GET /git/ref/heads/main') return reply(200, { object: { sha: state.head } });
    if (route === 'GET /contents/public/daily/index.json') return reply(200, JSON.parse(serializeIndex(state.index)));
    if (route.startsWith('GET /git/commits/')) return reply(200, { tree: { sha: state.commits[route.split('/').at(-1)].tree } });
    if (route === 'POST /git/blobs') { state.blobs++; return reply(201, { sha: 'b' }); }
    if (route === 'POST /git/trees') {
      const sha = `t${++state.n}`;
      state.trees[sha] = req.body;
      return reply(201, { sha });
    }
    if (route === 'POST /git/commits') {
      const sha = `commit${++state.n}`;
      state.commits[sha] = req.body;
      return reply(201, { sha });
    }
    if (route === 'PATCH /git/refs/heads/main') {
      if (pushInBetween) {
        pushInBetween = false;
        state.head = 'someone-elses-commit';
        state.commits[state.head] = { tree: 't-theirs' };
      }
      const commit = state.commits[req.body.sha];
      if (commit.parents[0] !== state.head) return reply(422, { message: 'Update is not a fast forward' });
      state.head = req.body.sha;
      const tree = state.trees[commit.tree];
      state.writes.push({ commit, tree });
      state.index = JSON.parse(tree.tree.find((f) => f.path.endsWith('index.json')).content).puzzles;
      return reply(200, {});
    }
    return reply(404, { message: `no route ${route}` });
  }).then((server) => ({ ...server, state }));
}

const row = (id, date) => ({ id, date, title: `Old ${id}`, difficulty: 'easy', blurb: 'Old.' });

async function runBot({ replies = [], puzzles, args = [], github = {} }) {
  const claude = await claudeServer(replies);
  const hub = await githubServer(puzzles, github);
  const archive = mkdtempSync(path.join(os.tmpdir(), 'daily-bot-'));
  const { code, output } = await new Promise((resolve) => {
    execFile(process.execPath, [bot, ...args], {
      env: { ...process.env, ANTHROPIC_API_KEY: 'sk-test', ANTHROPIC_BASE_URL: claude.url, GITHUB_TOKEN: 'gh-test', GITHUB_API_URL: hub.url, DAILY_ARCHIVE: archive },
    }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr }));
  });
  claude.close();
  hub.close();
  const saved = Object.fromEntries(readdirSync(archive).map((name) => [name, readFileSync(path.join(archive, name), 'utf8')]));
  rmSync(archive, { recursive: true });
  return { code, output, claude: claude.requests, hub: hub.state, saved };
}

test('writes, retries and publishes', { concurrency: true }, async (t) => {
  await t.test('a failed draft goes back with its problems, then one commit is published', async () => {
    const r = await runBot({ replies: [answer(TOO_LOOSE), answer(GOOD)], puzzles: [row(6, today), row(7, addDays(today, 3))] });
    assert.equal(r.code, 0, r.output);
    assert.equal(r.claude.length, 2);
    const [first, second] = r.claude.map((q) => q.body);
    assert.equal(first.model, 'claude-opus-5-6');
    assert.equal(first.fallbacks, 'default');
    assert.equal(first.output_config.format.type, 'json_schema');
    assert.deepEqual(second.messages.slice(0, 1), first.messages, 'earlier turns must not change');
    assert.equal(second.messages[1].role, 'assistant');
    assert.match(second.messages[2].content, /also accepts/);

    assert.equal(r.hub.writes.length, 1);
    const { commit, tree } = r.hub.writes[0];
    assert.equal(tree.base_tree, 't0');
    assert.deepEqual(tree.tree.map((f) => f.path), ['public/daily/0008.json', 'public/daily/index.json']);
    const day = addDays(today, 4);
    assert.equal(commit.message, `daily: #8 Test Lock (${difficultyFor(day)}, ${day})`);
    assert.deepEqual(r.hub.index.map((p) => p.id), [6, 7, 8]);

    const published = tree.tree[0].content;
    for (const secret of ['OPEN-SESAME', 'position XOR', 'function solve', 'sk-test', 'gh-test']) {
      assert.ok(!published.includes(secret) && !r.output.includes(secret), `${secret} must stay private`);
    }
    assert.equal(JSON.parse(r.saved['0008.json']).key, 'OPEN-SESAME');
    assert.match(r.output, /2 Claude calls, about \$0\.28/);
  });

  await t.test('a title that has been used is sent back', async () => {
    const used = { ...row(7, addDays(today, 3)), title: 'test lock' };
    const r = await runBot({ replies: [answer(GOOD), answer({ ...GOOD, title: 'Other Lock' })], puzzles: [used] });
    assert.equal(r.code, 0, r.output);
    assert.match(r.claude[1].body.messages[2].content, /has been used/);
    assert.equal(r.hub.index.at(-1).title, 'Other Lock');
  });

  await t.test('a refusal moves on to another idea in a new conversation', async () => {
    const r = await runBot({ replies: [refusal, answer(GOOD)], puzzles: [row(7, addDays(today, 3))] });
    assert.equal(r.code, 0, r.output);
    assert.equal(r.claude[1].body.messages.length, 1);
    assert.equal(r.hub.writes.length, 1);
  });

  await t.test('a push at the same moment is kept, not overwritten', async () => {
    const r = await runBot({ replies: [answer(GOOD)], puzzles: [row(7, addDays(today, 3))], github: { pushInBetween: true } });
    assert.equal(r.code, 0, r.output);
    assert.equal(r.hub.writes[0].commit.parents[0], 'someone-elses-commit');
    assert.equal(r.hub.writes[0].tree.base_tree, 't-theirs');
  });

  await t.test('nothing to do costs nothing', async () => {
    const r = await runBot({ puzzles: [row(7, addDays(today, 4))] });
    assert.equal(r.code, 0, r.output);
    assert.match(r.output, /nothing to do/);
    assert.equal(r.claude.length, 0);
  });

  await t.test('gives up after a fixed number of calls', async () => {
    const r = await runBot({ replies: Array(20).fill(answer(TOO_LOOSE)), puzzles: [row(7, addDays(today, 3))] });
    assert.equal(r.code, 1);
    assert.equal(r.claude.length, 6);
    assert.equal(r.hub.writes.length, 0);
  });

  await t.test('a rejected key is reported in plain words', async () => {
    const r = await runBot({ replies: [{ error: 401 }], puzzles: [row(7, today)] });
    assert.equal(r.code, 1);
    assert.match(r.output, /Claude rejected ANTHROPIC_API_KEY/);
    assert.equal(r.hub.writes.length, 0);
  });

  await t.test('a dry run publishes nothing', async () => {
    const r = await runBot({ replies: [answer(GOOD)], puzzles: [row(7, addDays(today, 9))], args: ['--dry-run'] });
    assert.equal(r.code, 0, r.output);
    assert.equal(r.hub.writes.length, 0);
    assert.ok(r.saved['dry-run.json'] && r.saved['dry-run.public.json']);
  });
});

test('scheduling', () => {
  const published = [{ date: '2026-12-26' }];
  assert.deepEqual(daysToFill(published, '2026-12-23', 4), ['2026-12-27']);
  assert.deepEqual(daysToFill(published, '2026-12-22', 4), []);
  assert.deepEqual(daysToFill(published, '2026-12-30', 2), ['2026-12-30', '2026-12-31', '2027-01-01'], 'a gap is skipped, not backfilled');
  assert.deepEqual(daysToFill([], '2027-02-28', 1), ['2027-02-28', '2027-03-01']);
  assert.equal(difficultyFor('2026-12-21'), 'easy');
  assert.equal(difficultyFor('2026-12-23'), 'medium');
  assert.equal(difficultyFor('2026-12-26'), 'hard');
  assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
});
