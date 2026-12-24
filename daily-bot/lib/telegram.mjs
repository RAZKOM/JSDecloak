/**
 * Messages to your phone, through a Telegram bot of yours. It needs a telegram.env next to bot.mjs.
 * Without one, everything works the same and nothing is sent.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

try {
  process.loadEnvFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'telegram.env'));
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}
const { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_API_URL = 'https://api.telegram.org' } = process.env;

export const hasTelegram = Boolean(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID);

async function call(method, params) {
  let response;
  try {
    response = await fetch(`${TELEGRAM_API_URL}/bot${TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, ...params }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    // The address has the token in it, so only the kind of error is passed on.
    throw new Error(`could not reach Telegram: ${e.cause?.code ?? e.name}`);
  }
  const answer = await response.json().catch(() => ({}));
  if (!answer.ok) throw new Error(`Telegram answered ${response.status}: ${answer.description ?? 'no reason given'}`);
}

/** Sends a message. A quiet one arrives without a sound. */
export async function tell(text, { quiet = false } = {}) {
  if (hasTelegram) await call('sendMessage', { text, disable_notification: quiet, link_preview_options: { is_disabled: true } });
}

/** Proves the settings work without sending anything. */
export const checkTelegram = () => call('getChat');
