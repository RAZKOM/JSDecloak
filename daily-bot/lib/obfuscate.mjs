import obfuscator from 'javascript-obfuscator';

/** No selfDefending or debugProtection: those exist to hang the reader's browser. */
const BASE = {
  target: 'browser-no-eval',
  compact: true,
  simplify: true,
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: true,
  stringArray: true,
  stringArrayThreshold: 1,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayIndexShift: true,
};

const PRESETS = {
  easy: {},
  medium: {
    stringArrayEncoding: ['base64'],
    numbersToExpressions: true,
    splitStrings: true,
    splitStringsChunkLength: 8,
  },
  hard: {
    stringArrayEncoding: ['base64', 'rc4'],
    numbersToExpressions: true,
    splitStrings: true,
    splitStringsChunkLength: 6,
    stringArrayWrappersCount: 2,
    stringArrayWrappersType: 'function',
    controlFlowFlattening: true,
    controlFlowFlatteningThreshold: 0.6,
    deadCodeInjection: true,
    deadCodeInjectionThreshold: 0.15,
    renameProperties: true,
    renamePropertiesMode: 'safe',
  },
};

/** Returns the obfuscated code and the new name of the global `validate`. */
export function obfuscate(source, difficulty, seed) {
  const result = obfuscator.obfuscate(source, {
    ...BASE,
    ...PRESETS[difficulty],
    seed,
    identifierNamesCache: {},
  });
  const names = result.getIdentifierNamesCache()?.globalIdentifiers ?? {};
  return { code: result.getObfuscatedCode(), validateName: names.validate ?? 'validate' };
}
