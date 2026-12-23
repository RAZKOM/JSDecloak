import type { Vault } from './dailyCatalog';

export interface VaultContents {
  key: string;
  technique: string;
  writeup: string;
  source: string;
  solver: string;
}

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/**
 * Tries a key on a puzzle's sealed write-up. The answer isn't stored anywhere on the site: a guess
 * is right when it decrypts, and null means it didn't. daily-bot/lib/puzzle.mjs does the sealing.
 */
export async function openVault(vault: Vault, guess: string): Promise<VaultContents | null> {
  const key = vault.foldCase ? guess.trim().toUpperCase() : guess.trim();
  if (!key) return null;
  if (!crypto.subtle) throw new Error('checking a key needs https or localhost');

  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), 'PBKDF2', false, ['deriveKey']);
  const aes = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: bytes(vault.salt), iterations: vault.iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(vault.iv) }, aes, bytes(vault.data));
  } catch {
    return null;
  }
  return JSON.parse(new TextDecoder().decode(plain)) as VaultContents;
}
