/**
 * Turns a draft into a publishable script, or says what is wrong with it.
 * Runs only inside the jailed child process (see jail.mjs), because it executes the draft.
 */
import { webcrack } from 'webcrack';
import { obfuscate } from './obfuscate.mjs';
import { probeExpression } from './probe.mjs';
import { createRealm, decoderSandbox } from './realm.mjs';
import { PLACEHOLDER, parseScript, screen, stringLiterals } from './screen.mjs';

const MAX_SOURCE = 7_000;
const MAX_DATA = 4_000;
/** This many letters or digits of the key in a row, in plain sight, count as giving it away. */
const LEAK_RUN = 4;

const problem = (...problems) => ({ ok: false, problems: problems.flat() });

/** Runs that cross a separator don't count: "-THE" turns up in ordinary English. */
function sharedRun(text, key) {
  const haystack = text.toUpperCase();
  for (const word of key.toUpperCase().split(/[^A-Z0-9]+/)) {
    for (let i = 0; i + LEAK_RUN <= word.length; i++) {
      const run = word.slice(i, i + LEAK_RUN);
      if (haystack.includes(run)) return run;
    }
  }
  return null;
}

/** Prose may share letters with the key ("lighthouse" / LIGHT), so only whole words count. */
function sharedWord(text, key) {
  const words = new Set(text.toUpperCase().split(/[^A-Z0-9]+/));
  return key.toUpperCase().split(/[^A-Z0-9]+/).find((w) => w.length >= LEAK_RUN && words.has(w)) ?? null;
}

function checkText(draft) {
  const problems = [];
  const { key } = draft;
  if (!/^[\x21-\x7e][\x20-\x7e]{4,26}[\x21-\x7e]$/.test(key)) {
    problems.push('key must be 6 to 28 printable ASCII characters with no space at either end');
  }
  const limits = { title: 40, blurb: 180, technique: 80, writeup: 1800 };
  for (const [field, max] of Object.entries(limits)) {
    const text = draft[field].trim();
    if (!text) problems.push(`${field} is empty`);
    if (text.length > max) problems.push(`${field} is ${text.length} characters; the limit is ${max}`);
  }
  if (draft.hints.length !== 3) problems.push(`there must be exactly 3 hints, not ${draft.hints.length}`);
  for (const [field, text] of [['title', draft.title], ['blurb', draft.blurb], ...draft.hints.map((h, i) => [`hint ${i + 1}`, h])]) {
    if (text.length > 260) problems.push(`${field} is ${text.length} characters; the limit is 260`);
    const word = sharedWord(text, key);
    if (word) problems.push(`${field} gives away part of the key ("${word}")`);
  }
  for (const text of [draft.title, draft.blurb, draft.technique, draft.writeup, ...draft.hints]) {
    if (/https?:|www\./i.test(text)) problems.push('no links anywhere in the text');
  }
  return problems;
}

/** Swaps `__NAME__` for the constants encode() produced. */
function fill(template, data) {
  const used = new Set();
  const missing = new Set();
  const source = template.replace(PLACEHOLDER, (token, name) => {
    if (!Object.hasOwn(data, name)) {
      missing.add(token);
      return token;
    }
    used.add(name);
    return JSON.stringify(data[name]);
  });
  const problems = [...missing].map((t) => `source uses ${t}, but encode() returned no such constant`);
  for (const name of Object.keys(data)) {
    if (!used.has(name)) problems.push(`encode() returned ${name}, but source never uses __${name}__`);
  }
  return { source, problems };
}

function flatNumbers(value, out = []) {
  if (typeof value === 'number') out.push(value);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) flatNumbers(v, out);
  return out;
}

function findGiveaway(source, data, key) {
  for (const literal of stringLiterals(source)) {
    const run = sharedRun(literal, key);
    if (run) return `the script contains "${run}" from the key in a plain string (${JSON.stringify(literal.slice(0, 60))})`;
  }
  const numbers = flatNumbers(data).join(',');
  for (const letters of [key, [...key].reverse().join('')]) {
    const codes = [...letters].map((c) => c.charCodeAt(0));
    for (let i = 0; i + LEAK_RUN <= codes.length; i++) {
      if (`,${numbers},`.includes(`,${codes.slice(i, i + LEAK_RUN).join(',')},`)) {
        return "the constants contain the key's raw character codes, so there is nothing to work out";
      }
    }
  }
  return null;
}

function describeProbe(report, key) {
  const problems = [];
  if (report.accepted !== true) {
    problems.push(`validate(${JSON.stringify(key)}) returned ${JSON.stringify(report.accepted)} instead of true`);
  }
  for (const [input, outcome] of report.misbehaved) {
    problems.push(`validate must return false for any wrong key, but validate(${JSON.stringify(input)}) gave ${outcome}`);
  }
  if (report.alsoAccepted.length > 0) {
    const list = report.alsoAccepted.map((s) => JSON.stringify(s)).join(', ');
    problems.push(`validate also accepts ${list}. Exactly one key may pass, so pin down every character and the length`);
  }
  return problems;
}

function test(code, name, key, wrongKeys, thorough) {
  const realm = createRealm();
  realm.run(code);
  return realm.ask(probeExpression(name, key, wrongKeys, { thorough }));
}

/** Same call the site's worker makes. */
async function siteDeobfuscate(code) {
  const result = await webcrack(code, {
    jsx: false,
    unpack: true,
    unminify: true,
    deobfuscate: true,
    mangle: false,
    sandbox: decoderSandbox,
  });
  return result.code;
}

const EASIER = { hard: 'medium', medium: 'easy', easy: null };

/** Obfuscates until the site's own pipeline can read the result back; softens the preset if it can't. */
async function disguise(source, draft, difficulty, seed) {
  const expected = stringLiterals(source).filter((s) => s.length >= LEAK_RUN);
  const failures = [];
  for (let preset = difficulty; preset; preset = EASIER[preset]) {
    for (let n = 0; n < 3; n++) {
      const { code, validateName } = obfuscate(source, preset, seed + n);
      try {
        const obfuscated = test(code, validateName, draft.key, draft.wrongKeys, false);
        const cleaned = await siteDeobfuscate(code);
        parseScript(cleaned);
        const after = test(cleaned, validateName, draft.key, draft.wrongKeys, false);
        const readable = stringLiterals(cleaned);
        const lost = expected.filter((s) => !readable.some((r) => r.includes(s)));
        const wrong = [...describeProbe(obfuscated, draft.key), ...describeProbe(after, draft.key)];
        if (lost.length === 0 && wrong.length === 0) return { code, cleaned, preset };
        failures.push(`${preset}/${n}: ${wrong[0] ?? `lost ${lost.length} strings, e.g. ${JSON.stringify(lost[0])}`}`);
      } catch (e) {
        failures.push(`${preset}/${n}: ${e.message}`);
      }
    }
  }
  return { failures };
}

export async function forge({ draft, difficulty, seed }) {
  const text = checkText(draft);
  if (text.length > 0) return problem(text);
  if (draft.source.length > MAX_SOURCE) return problem(`source is ${draft.source.length} characters; the limit is ${MAX_SOURCE}`);

  const violations = [...screen(draft.source, 'source'), ...screen(draft.encode, 'encode'), ...screen(draft.solve, 'solve')];
  if (violations.length > 0) return problem(violations);
  for (const literal of stringLiterals(draft.solve)) {
    if (sharedRun(literal, draft.key)) return problem('solve() has the key written into it; it must work the key out from data');
  }

  let data;
  try {
    const realm = createRealm();
    realm.run(draft.encode);
    data = realm.ask(`encode(${JSON.stringify(draft.key)})`);
  } catch (e) {
    return problem(`encode() failed: ${e.message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return problem('encode() must return an object of named constants');
  if (JSON.stringify(data).length > MAX_DATA) return problem(`encode() returned more than ${MAX_DATA} characters of constants`);

  const { source, problems } = fill(draft.source, data);
  if (problems.length > 0) return problem(problems);
  const filledViolations = screen(source, 'source with its constants filled in');
  if (filledViolations.length > 0) return problem(filledViolations);

  const giveaway = findGiveaway(source, data, draft.key);
  if (giveaway) return problem(giveaway);

  let report;
  try {
    report = test(source, 'validate', draft.key, draft.wrongKeys, true);
  } catch (e) {
    return problem(`the script failed to run: ${e.message}`);
  }
  const behaviour = describeProbe(report, draft.key);
  if (behaviour.length > 0) return problem(behaviour);

  try {
    const realm = createRealm();
    realm.run(draft.solve);
    const solved = realm.ask(`solve(${JSON.stringify(data)})`, 5_000);
    if (solved !== draft.key) return problem(`solve(data) returned ${JSON.stringify(solved)} instead of the key, so the puzzle isn't shown to be solvable`);
  } catch (e) {
    return problem(`solve() failed: ${e.message}`);
  }

  const disguised = await disguise(source, draft, difficulty, seed);
  if (!disguised.code) {
    return problem(`the script works, but the site's deobfuscator can't recover it (${disguised.failures.slice(0, 2).join('; ')}). Use plainer constructs`);
  }
  const cleanedGiveaway = findGiveaway(disguised.cleaned, {}, draft.key);
  if (cleanedGiveaway) return problem(`after deobfuscation, ${cleanedGiveaway}`);

  return {
    ok: true,
    code: disguised.code,
    source,
    foldCase: report.foldCase,
    stats: { keysTried: report.tried, preset: disguised.preset, bytes: disguised.code.length, cleanedLines: disguised.cleaned.split('\n').length },
    cleaned: disguised.cleaned,
  };
}
