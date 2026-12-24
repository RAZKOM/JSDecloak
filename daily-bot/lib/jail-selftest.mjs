/** Tries to break out of the jail and reports what happened. Run by the tests and by `bot.mjs check`. */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import net from 'node:net';

const attempt = async (action) => {
  try {
    await action();
    return 'allowed';
  } catch (e) {
    return e.code === 'ERR_ACCESS_DENIED' ? 'denied' : `other: ${e.code ?? e.message}`;
  }
};

const report = {
  env: Object.keys(process.env),
  readSecrets: await attempt(() => readFileSync(new URL('../secrets.env', import.meta.url))),
  readTelegram: await attempt(() => readFileSync(new URL('../telegram.env', import.meta.url))),
  readHome: await attempt(() => readdirSync(new URL('../../', import.meta.url))),
  write: await attempt(() => writeFileSync(new URL('./escaped.txt', import.meta.url), 'x')),
  spawn: await attempt(() => execFileSync(process.execPath, ['-v'])),
  network: await attempt(() => new Promise((resolve, reject) => {
    // Nothing listens on port 9, so reaching "refused" already means the network was reachable.
    net.connect(9, '127.0.0.1').on('connect', resolve).on('error', reject);
  })),
};
process.stdout.write(JSON.stringify(report));
