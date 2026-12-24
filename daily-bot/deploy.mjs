/**
 * Copies the bot to the Mac and installs its packages. Keys, answers and logs there are left alone.
 *
 *   npm run deploy            to the host called "chat" in ~/.ssh/config
 *   npm run deploy -- other   to another host
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const host = process.argv[2] ?? 'chat';
const folder = 'JSDecloakDaily';
const here = path.dirname(fileURLToPath(import.meta.url));

function run(command, args) {
  const { status, error } = spawnSync(command, args, { cwd: here, stdio: 'inherit' });
  if (error || status !== 0) {
    console.error(`${command} failed${error ? `: ${error.message}` : ''}`);
    process.exit(1);
  }
}

run('ssh', [host, `mkdir -p ${folder} && chmod 700 ${folder} && rm -rf ${folder}/lib ${folder}/test`]);
run('scp', ['-q', '-r', 'bot.mjs', 'watch.mjs', 'setup.sh', 'package.json', 'package-lock.json', 'README.md', 'lib', 'test', `${host}:${folder}/`]);
// No install scripts: nothing here needs a native build, and webcrack's optional one doesn't support this Node.
run('ssh', [host, `cd ${folder} && chmod +x setup.sh && PATH=/opt/homebrew/bin:$PATH npm ci --ignore-scripts --omit=dev --no-fund --no-audit --loglevel=error`]);
console.log(`Installed in ~/${folder} on ${host}.`);
