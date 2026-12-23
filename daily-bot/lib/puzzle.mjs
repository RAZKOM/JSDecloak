/** The published format: one row per puzzle in index.json, and one file per puzzle next to it. */

const ITERATIONS = 150_000;
const base64 = (bytes) => Buffer.from(bytes).toString('base64');

export const puzzlePath = (id) => `public/daily/${String(id).padStart(4, '0')}.json`;
export const INDEX_PATH = 'public/daily/index.json';

/**
 * Encrypts the write-up with the answer itself. The site has nothing to compare a guess with: a
 * guess is right when it decrypts. src/utils/dailyVault.ts is the other half of this.
 */
export async function seal(contents, key, foldCase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const secret = new TextEncoder().encode(foldCase ? key.toUpperCase() : key);
  const material = await crypto.subtle.importKey('raw', secret, 'PBKDF2', false, ['deriveKey']);
  const aes = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const plain = new TextEncoder().encode(JSON.stringify(contents));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, plain);
  return { iterations: ITERATIONS, foldCase, salt: base64(salt), iv: base64(iv), data: base64(data) };
}

/** The public file for a draft that passed the forge. */
export async function buildPuzzle({ id, date, difficulty, draft, forged }) {
  return {
    id,
    date,
    title: draft.title.trim(),
    difficulty,
    blurb: draft.blurb.trim(),
    code: forged.code,
    hints: draft.hints.map((hint) => hint.trim()),
    vault: await seal(
      {
        key: draft.key,
        technique: draft.technique.trim(),
        writeup: draft.writeup.trim(),
        source: forged.source.trim(),
        solver: draft.solve.trim(),
      },
      draft.key,
      forged.foldCase,
    ),
  };
}

export const indexRow = ({ id, date, title, difficulty, blurb }) => ({ id, date, title, difficulty, blurb });

/** One puzzle per line, so each day's commit is a one-line diff. */
export function serializeIndex(puzzles) {
  const rows = puzzles.map((p) => `    ${JSON.stringify(p)}`).join(',\n');
  return `{\n  "version": 1,\n  "puzzles": [\n${rows}\n  ]\n}\n`;
}

export const serializePuzzle = (puzzle) => `${JSON.stringify(puzzle, null, 2)}\n`;
