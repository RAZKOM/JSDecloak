/** Runs untrusted puzzle code. Only ever imported by the jailed child process. */
import vm from 'node:vm';

const NO_CODEGEN = { strings: false, wasm: false };

/**
 * A fresh global with language built-ins and a recording console, and no host objects: nothing in
 * here leads back to Node. Values only cross the boundary as JSON text.
 */
export function createRealm() {
  const context = vm.createContext(Object.create(null), { codeGeneration: NO_CODEGEN });
  vm.runInContext(
    'globalThis.__printed = []; globalThis.console = { log: (...a) => { __printed.push(a.map(String).join(" ")); } };',
    context,
  );
  return {
    run(code, timeout = 2_000) {
      vm.runInContext(code, context, { timeout });
    },
    ask(expression, timeout = 4_000) {
      const json = vm.runInContext(`JSON.stringify(${expression})`, context, { timeout });
      return typeof json === 'string' ? JSON.parse(json) : undefined;
    },
  };
}

/** Stand-in for webcrack's isolated-vm sandbox: evaluates the string decoders it extracted. */
export async function decoderSandbox(code) {
  return Array.from(
    vm.runInNewContext(code, Object.create(null), { timeout: 10_000, contextCodeGeneration: NO_CODEGEN }),
  );
}
