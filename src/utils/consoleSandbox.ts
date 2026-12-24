import workerSource from '../workers/console.worker.js?raw';
import type { LogLevel } from '../types';

/** Something to run. `code` and `hasValue` come from prepareReplInput. */
export interface SandboxJob {
  code: string;
  hasValue: boolean;
  /** Printed when it works out, in place of the value. */
  answer?: string;
}

export interface SandboxMessage {
  level: LogLevel;
  /** Null when a run ends with nothing to show, like after `let a = 1`. */
  text: string | null;
  /** Set on the message that ends a run. Runs end in the order they started. */
  run?: number;
}

export interface ConsoleSandbox {
  run: (run: number, job: SandboxJob) => void;
  /** Stops whatever is running. The variables go with it. */
  restart: () => void;
  dispose: () => void;
}

// Scripts may run and that's all. The worker inherits this, so no network either.
const CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; worker-src blob:";

/** Passes messages between the page and the worker. A string is the worker's source, and starts a new one. */
const FRAME = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<script>
  let worker;
  const broken = ({ message }) => parent.postMessage(
    { level: 'err', text: 'the console can\\'t run in this browser' + (message ? ': ' + message : ''), run: Infinity }, '*');
  addEventListener('message', ({ source, data }) => {
    if (source !== parent) return;
    if (typeof data !== 'string') return worker?.postMessage(data);
    worker?.terminate();
    try {
      worker = new Worker(URL.createObjectURL(new Blob([data], { type: 'text/javascript' })));
      worker.onmessage = (e) => parent.postMessage(e.data, '*');
      worker.onerror = broken;
    } catch (e) {
      broken(e);
    }
  });
</script>`;

/**
 * Where the console tab runs code: a worker, because that can be stopped in the middle of an endless
 * loop, inside a sandboxed frame, which keeps pasted code away from saved sessions and the network.
 */
export function createConsoleSandbox(onMessage: (message: SandboxMessage) => void): ConsoleSandbox {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.hidden = true;
  frame.srcdoc = FRAME;
  const loaded = new Promise((resolve) => {
    frame.addEventListener('load', resolve, { once: true });
  });
  const post = (data: unknown) => void loaded.then(() => frame.contentWindow?.postMessage(data, '*'));

  const listen = ({ source, data }: MessageEvent) => {
    if (source !== frame.contentWindow) return;
    // Code in there can call postMessage too, so this may not be one of ours.
    if (data?.text === null || typeof data?.text === 'string') onMessage(data);
  };
  window.addEventListener('message', listen);
  document.body.append(frame);
  post(workerSource);

  return {
    run: (run, { code, hasValue, answer }) => post({ run, code, hasValue, answer }),
    restart: () => post(workerSource),
    dispose: () => {
      window.removeEventListener('message', listen);
      frame.remove();
    },
  };
}
