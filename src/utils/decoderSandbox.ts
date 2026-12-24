import workerSource from '../workers/decoder.worker.js?raw';
import { createSandbox } from './sandbox';

/** A normal decoder is done in milliseconds. */
const PATIENCE_MS = 10_000;

/**
 * Runs the string decoder Webcrack found in a script and resolves with what it returns. That's the
 * script's own code, so every call gets a new sandbox, for a limited time.
 */
export function runDecoder(code: string, signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const end = () => {
      window.clearTimeout(timer);
      sandbox.dispose();
    };
    const fail = (reason: string) => {
      end();
      reject(new Error(reason));
    };
    const sandbox = createSandbox(
      (data) => {
        const { value, error } = (data ?? {}) as { value?: unknown; error?: unknown };
        if (error !== undefined) return fail(String(error));
        end();
        resolve(value);
      },
      (reason) => fail(`the sandbox can't run in this browser: ${reason}`),
    );
    const timer = window.setTimeout(
      () => fail(`the script's own string decoder was still running after ${PATIENCE_MS / 1000} seconds, so it was stopped`),
      PATIENCE_MS,
    );
    signal.addEventListener('abort', () => fail('stopped'), { once: true });
    sandbox.start(workerSource);
    sandbox.post({ code });
  });
}
