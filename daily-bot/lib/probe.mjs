/**
 * Behaviour tests that run next to `validate` inside the realm.
 *
 * "Exactly one key works" can't be proven in general, so this hunts for near misses instead: every
 * one-character edit, every swap, and the paired edits that slip past sums and XOR checksums.
 */
function probe(check, key, wrongKeys, thorough) {
  const verdict = (s) => {
    try {
      return check(s);
    } catch (e) {
      return `threw ${e && e.name}`;
    }
  };
  const lower = key.toLowerCase();
  const upper = key.toUpperCase();
  const foldCase = lower !== upper && verdict(lower) === true && verdict(upper) === true;
  const norm = (s) => (foldCase ? s.trim().toUpperCase() : s.trim());
  const target = norm(key);
  const seen = new Set();
  const alsoAccepted = [];
  const misbehaved = [];

  const attempt = (s) => {
    if (norm(s) === target || seen.has(s)) return;
    seen.add(s);
    const v = verdict(s);
    if (v === true) {
      if (alsoAccepted.length < 5) alsoAccepted.push(s);
    } else if (v !== false && misbehaved.length < 3) {
      misbehaved.push([s, String(v)]);
    }
  };

  const chars = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
  const codes = Array.from(key, (c) => c.charCodeAt(0));
  const edit = (pairs) => {
    const next = codes.slice();
    for (const [i, code] of pairs) {
      if (code < 32 || code > 126) return;
      next[i] = code;
    }
    attempt(String.fromCharCode(...next));
  };

  for (const s of wrongKeys) attempt(s);
  for (const s of ['', ' ', 'a', key + key, key + ' x', `${key}!`, lower, upper, Array.from(key).reverse().join('')]) attempt(s);
  attempt(key.replace(/[^a-z0-9]/gi, ''));
  attempt('x'.repeat(200));

  for (let i = 0; i < key.length; i++) {
    attempt(key.slice(0, i) + key.slice(i + 1));
    for (const c of thorough ? chars : ['A', 'z', '0', '-']) edit([[i, c.charCodeAt(0)]]);
  }

  if (thorough) {
    for (let i = 0; i <= key.length; i++) {
      for (const c of chars) attempt(key.slice(0, i) + c + key.slice(i));
    }
    for (let i = 0; i < key.length; i++) {
      for (let j = i + 1; j < key.length; j++) {
        edit([[i, codes[j]], [j, codes[i]]]);
        for (let d = 1; d <= 3; d++) {
          edit([[i, codes[i] + d], [j, codes[j] - d]]);
          edit([[i, codes[i] - d], [j, codes[j] + d]]);
        }
        for (let d = 1; d <= 7; d++) edit([[i, codes[i] ^ d], [j, codes[j] ^ d]]);
      }
    }
    let state = 0x2545f491;
    for (let n = 0; n < 1500; n++) {
      edit(codes.map((_, i) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return [i, 32 + (state >>> 8) % 95];
      }));
    }
  }

  return { accepted: verdict(key), foldCase, alsoAccepted, misbehaved, tried: seen.size };
}

/** An expression that evaluates to the probe's report. `name` is what `validate` is called in there. */
export function probeExpression(name, key, wrongKeys, { thorough }) {
  const args = [JSON.stringify(key), JSON.stringify(wrongKeys), JSON.stringify(thorough)];
  return `(${probe})(${name}, ${args.join(', ')})`;
}
