/** Names an obfuscator made up. No two scripts have the same ones. */
const GENERATED = /_0x[0-9a-f]{3,}/gi;
const WORD = /[\w$]{3,}/g;

/**
 * Whether `next` is still the script in `previous`, edited or reformatted, rather than other code
 * pasted over it. A third is enough, since a wrong no costs someone their renames.
 */
export function isSameScript(previous: string, next: string): boolean {
  if (previous === next) return true;
  const isObfuscated = (previous.match(GENERATED)?.length ?? 0) >= 3;
  const namesIn = (code: string) => new Set(code.match(isObfuscated ? GENERATED : WORD));
  const before = namesIn(previous);
  const now = namesIn(next);
  const kept = [...before].filter((name) => now.has(name)).length;
  // A long script has most ordinary words in it somewhere, so with those its length counts too.
  return kept * 3 >= (isObfuscated ? before.size : Math.max(before.size, now.size));
}
