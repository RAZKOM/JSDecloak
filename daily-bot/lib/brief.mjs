import { ALLOWED_GLOBALS, FORBIDDEN_NAMES } from './screen.mjs';

/**
 * Starting points, picked at random and not reused until the pool has mostly gone round. Without
 * them the model settles into a few favourites. Add your own: one line each is enough.
 */
export const MECHANISMS = {
  easy: [
    'each character is XORed with a number that grows by a fixed step',
    'the second half of the key is checked against the first half',
    'characters are looked up in a scrambled alphabet and compared by position',
    'each pair of neighbouring characters adds up to a listed total, with the first one given',
    'character codes are written in base 5 and joined into one long string',
    'the key is written into a small grid by rows and read out by columns',
    'every character moves around a clock face with 97 hours',
    'the bits of each character are rotated by its position',
    'the key is dealt into piles like playing cards, then the piles are stacked',
    'odd and even positions are changed in two different ways',
    'each character is compared with a mirror image of the alphabet',
    'digits and letters take different branches, each with its own small rule',
  ],
  medium: [
    'a linear feedback shift register produces a keystream',
    'pairs of characters are multiplied by a 2 by 2 matrix, modulo 97',
    'a scrambled 256-entry table is built in a loop, then used for substitution',
    'the key is shuffled by a seeded Fisher-Yates shuffle, then shifted',
    'three characters at a time are packed into one number with mixed radices',
    'the key steers a token across a board, and every square it visits is logged',
    'a Huffman tree turns the key into bits, which are packed into bytes',
    'the bits of neighbouring characters are interleaved like a zipper',
    'each character is encrypted with the one before it, starting from a fixed value',
    'the key fills a grid in a spiral, and the row and column contents are transformed',
    'a finite state machine reads the key, and every transition leaves a mark in a log',
    'a linked structure is walked in an order that the data decides',
    'a Playfair-style square replaces pairs of characters',
    'run lengths and a dictionary compress the key into a list of tokens',
  ],
  hard: [
    'a register machine with a jump instruction runs a program stored as numbers',
    'three rotors step like an odometer and substitute each character on the way through',
    'the key is encrypted forwards and then backwards, each pass feeding on the last output',
    'the key becomes one BigInt, multiplied and added modulo a prime',
    'the key is the list of coefficients of a polynomial modulo 101, given at enough points to solve for them',
    'a chain of closures, each deciding which one runs next',
    'a tiny regular-expression engine whose pattern is stored as data',
    'a substitution-permutation network with four small rounds',
    'a priority queue schedules the checks, and each one changes the priority of the rest',
    'the key is a sequence of moves that solves a small sliding or peg puzzle with exactly one solution',
    'a self-modifying table: each lookup swaps two entries, as in RC4',
    'a tree of expressions stored as nested arrays is evaluated against the key',
  ],
};

export const SETTINGS = [
  'a lighthouse with one keeper', 'a night train', 'a mountain observatory', 'a greenhouse in winter',
  'a submarine galley', 'a jazz club after closing', 'a clock tower under repair', 'a seaside arcade',
  'a pirate radio station', 'a ski lift', 'an aquarium at feeding time', 'a bakery at four in the morning',
  'a small-town post office', 'an Antarctic research base', 'a chess club', 'a beekeeper’s shed',
  'a natural history museum', 'a weather balloon', 'a ferry crossing', 'a tram depot', 'a karaoke bar',
  'a library basement', 'a roller rink', 'a drive-in cinema', 'a lost-and-found counter', 'a seed vault',
  'a planetarium', 'a laundromat', 'a haunted hotel with good reviews', 'a model railway club',
  'a cheese cave', 'a crossword editor’s desk', 'a space station vending machine', 'a village fete',
  'a pinball repair shop', 'a map maker’s studio', 'a dog show', 'a tea house', 'a stage magician’s trunk',
  'a deep-sea cable ship', 'a snowplough on its rounds', 'a thrift store', 'a typewriter museum',
  'a hot air balloon race', 'a noodle stall', 'a campsite in the rain', 'a puppet theatre', 'a recycling plant',
  'an opera’s prop room', 'a mushroom hunt',
];

const LEVELS = {
  easy: 'One idea, in 15 to 35 lines. Someone who has just used a deobfuscator for the first time should get it in about five minutes.',
  medium: 'One idea with a twist, or two that interact, in 25 to 60 lines. About a quarter of an hour for someone comfortable with JavaScript.',
  hard: 'A small machine the player has to understand before they can reverse it, in 45 to 110 lines. Up to an hour for someone who enjoys this. Long and tedious is not hard.',
};

/** Shown to Claude as a model answer. Never published, because this file is public. */
export const EXAMPLE = {
  title: 'Coat Check',
  blurb: 'The attendant hands out numbered tickets and insists there is a system.',
  technique: 'a linear formula applied to each character',
  key: 'TWO-COATS-ONE-HAT',
  source: `'use strict';

// Every item gets a ticket: three times its letter, plus the number of the hook it hangs on.
const TICKETS = __TICKETS__;
const FIRST_HOOK = 40;

function ticketFor(letter, hook) {
  return letter.charCodeAt(0) * 3 + hook;
}

function validate(key) {
  if (key.length !== TICKETS.length) return false;
  return TICKETS.every((ticket, i) => ticketFor(key[i], FIRST_HOOK + i) === ticket);
}

for (const claim of ['the grey one', 'it looked just like that', 'I lost my number']) {
  console.log(claim + ': ' + (validate(claim) ? 'here you are' : 'not without a ticket'));
}`,
  encode: `function encode(key) {
  return { TICKETS: [...key].map((letter, i) => letter.charCodeAt(0) * 3 + 40 + i) };
}`,
  solve: `function solve(data) {
  return data.TICKETS.map((ticket, i) => String.fromCharCode((ticket - 40 - i) / 3)).join('');
}`,
  wrongKeys: ['TWO-COATS-ONE-BAG', 'ONE-COAT', 'I lost my number'],
  hints: [
    'The list of numbers has one entry for every character of the key. Look at how a single entry is made.',
    'Each entry is a small formula with two inputs, and you already know one of them.',
    'Take an entry, subtract 40, subtract its position counting from 0, and divide by 3. That is a character code.',
  ],
  writeup: `Each character code is multiplied by 3, and the hook number is added. Hooks start at 40 and go up by one, so the same letter gets a different ticket every time it appears.

The formula has one unknown, so it can be run backwards: subtract the hook number, divide by 3, and turn the result into a character. If a division ever left a remainder, you would know you had the hook wrong.

A multiply and an add is called an affine cipher, and it is one of the oldest there is. The same shape appears in hash functions and random number generators, where the multiplier spreads nearby values apart.`,
};

function renderExample(example) {
  const lines = (items) => items.map((item, i) => `${i + 1}. ${item}`).join('\n');
  return Object.entries(example)
    .map(([field, value]) => (Array.isArray(value) ? `${field}:\n${lines(value)}` : `${field}:${value.includes('\n') ? '\n' : ' '}${value}`))
    .join('\n');
}

export const SYSTEM = `You write the daily puzzle for JSDecloak, a browser workbench for deobfuscating JavaScript.

A puzzle is a short script with a function validate(key) that returns true for exactly one key. We obfuscate your script before it is published. The player runs a deobfuscator and gets readable code back, except that every variable and function now has a name like _0x4f2a1c and the comments are gone. They work out what the code does, reverse it, and type the key into the site. People do this over a coffee. Aim for a small idea told well, and a key that makes them smile when it appears.

# What to return

title: 2 to 4 words, at most 40 characters.
blurb: one or two sentences that set the scene, at most 180 characters. Shown before the player starts, so nothing about how the check works.
technique: what the mechanism is, in under 80 characters. Shown after solving.
key: the answer. 6 to 28 printable ASCII characters with no space at either end. Usually a short phrase in capitals with hyphens that pays off the setting.
source: the puzzle script.
encode: a script that declares function encode(key) and returns the constants the source needs.
solve: a script that declares function solve(data), receives those constants, and returns the key.
wrongKeys: 3 to 5 keys someone might plausibly try.
hints: exactly 3, each under 260 characters. The first points at where to look, the second names the idea, the third is close to a recipe.
writeup: 80 to 220 words in 2 or 3 short paragraphs, shown after solving. Explain how the check works, how to undo it, and where the idea turns up in the real world.

# Constants

Don't calculate encoded values yourself. Where the source needs one, write a placeholder in capitals as a bare expression, for example const SHELF = __SHELF__; and return it from encode as { SHELF: [...] }. We run encode(key), write the results into the source as JSON, and check that validate accepts the key.

solve is our proof that the puzzle is fair. It has to work the key out from the constants, by undoing the steps or by a small search. It must not contain the key.

# Rules a program checks

- Exactly one key passes. Compare every character, directly or after a step that can be undone, and check the length. A sum, checksum or hash lets other keys through. The check may ignore upper and lower case, but only for the whole key.
- validate returns true or false for every string, including an empty one and one that is far too long. It never throws, and it is fast.
- No four letters or digits in a row from the key appear in any string in the script. No word of the key appears in the title, blurb or hints. The constants are not simply the key's character codes.
- The script only computes. No async code, imports, timers, dates or randomness. "this" appears only inside classes.
- The only globals allowed are ${ALLOWED_GLOBALS.join(', ')}. The only console method is console.log.
- These names never appear as properties or strings: ${FORBIDDEN_NAMES.join(', ')}. A class may have a constructor.
- source is at most 7000 characters. The constants are at most 4000 characters as JSON.
- No links anywhere.

# What makes a good one

The strings, numbers and output are all the player sees at first, so let them carry the setting. End the script with a loop that tries two or three wrong keys and prints an in-character refusal.

Name things for the setting and comment the code for a reader who has just solved it, because we show them your source afterwards.

A player should be able to reverse it by reasoning, with a few lines of code at most. No real cryptography such as AES or SHA, no search bigger than trying every character at one position, and nothing that depends on knowledge the code doesn't contain.

Write the text plainly, for a curious adult. No hype and no exclamation marks.

# Example

${renderExample(EXAMPLE)}`;

const pick = (items) => items[Math.floor(Math.random() * items.length)];

/** Leaves out whatever was used recently, unless that would leave nothing to choose from. */
function pickFresh(pool, used) {
  const recent = new Set(used.slice(-Math.floor(pool.length * 0.75)));
  const fresh = pool.filter((item) => !recent.has(item));
  return pick(fresh.length > 0 ? fresh : pool);
}

export function chooseIdea(difficulty, archive) {
  const pool = MECHANISMS[difficulty];
  return {
    mechanism: pickFresh(pool, archive.map((a) => a.mechanism).filter((m) => pool.includes(m))),
    setting: pickFresh(SETTINGS, archive.map((a) => a.setting).filter(Boolean)),
  };
}

export function writeBrief({ id, date, difficulty, idea, published }) {
  const day = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
  const recent = published.slice(-30).map((p) => `- ${p.title}: ${p.blurb}`).join('\n');
  return `Write puzzle #${id}, for ${day}.

Difficulty: ${difficulty}. ${LEVELS[difficulty]}

Mechanism: ${idea.mechanism}. Treat this as the core and make it your own.
Setting: ${idea.setting}. If the date has a well-known occasion you may use that instead.

These are already published. Pick a different title, key and angle:
${recent}`;
}

export function writeFeedback(problems) {
  return `That draft didn't pass the checks:

${problems.map((p) => `- ${p}`).join('\n')}

Fix it and return the whole puzzle again. Keep the idea unless the idea is what's wrong.`;
}
