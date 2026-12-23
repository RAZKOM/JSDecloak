/**
 * Runs forge.mjs in a process that has no network, no secrets and no disk beyond this package's
 * own code. (Node 25+ is what denies the network; on Node 24 the other limits still hold.)
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_REPLY = 2_000_000;

export function jailFlags() {
  return [
    '--permission',
    `--allow-fs-read=${path.join(root, 'lib', '*')}`,
    `--allow-fs-read=${path.join(root, 'node_modules', '*')}`,
    `--allow-fs-read=${path.join(root, 'package.json')}`,
    '--max-old-space-size=512',
  ];
}

export function runJailed(script, input, timeoutMs = 90_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...jailFlags(), script], {
      cwd: root,
      // Nothing is inherited, so the API key and GitHub token never exist in there.
      env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let killed = null;
    const kill = (why) => {
      killed = why;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => kill(`took longer than ${timeoutMs / 1000}s`), timeoutMs);
    child.stdout.on('data', (d) => {
      out += d;
      if (out.length > MAX_REPLY) kill('replied with too much data');
    });
    child.stderr.on('data', (d) => { err = (err + d).slice(-2_000); });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (killed) resolve({ ok: false, problems: [`checking the script ${killed}`] });
      else if (code !== 0) resolve({ ok: false, problems: [`checking the script crashed: ${err.trim().split('\n').slice(-4).join(' ')}`] });
      else resolve(out);
    });
    child.stdin.end(input);
  });
}

export async function forgeInJail(request) {
  const reply = await runJailed(path.join(root, 'lib', 'forge-child.mjs'), JSON.stringify(request));
  return typeof reply === 'string' ? JSON.parse(reply) : reply;
}
