/** Scripts may run and that's all. The worker inherits this, so no network either. */
const CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; worker-src blob:";

/** Passes messages between the page and the worker. A string is the worker's source, and starts a new one. */
const FRAME = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<script>
  let worker;
  let url;
  const broken = ({ message }) => parent.postMessage({ broken: message || 'its worker failed' }, '*');
  addEventListener('message', ({ source, data }) => {
    if (source !== parent) return;
    if (typeof data !== 'string') return worker?.postMessage(data);
    worker?.terminate();
    URL.revokeObjectURL(url);
    try {
      url = URL.createObjectURL(new Blob([data], { type: 'text/javascript' }));
      worker = new Worker(url);
      worker.onmessage = (e) => parent.postMessage(e.data, '*');
      worker.onerror = broken;
    } catch (e) {
      broken(e);
    }
  });
</script>`;

export interface Sandbox {
  /** Runs this source in a new worker. The last one ends, even in the middle of an endless loop. */
  start: (workerSource: string) => void;
  /** Sends the worker a message. Anything but a string. */
  post: (data: object) => void;
  dispose: () => void;
}

/**
 * Where code from someone else runs: a worker, because that can be stopped, inside a sandboxed
 * frame, which keeps it away from saved sessions and the network. The code in there can send
 * messages too, so `onMessage` has to look at what it gets.
 */
export function createSandbox(onMessage: (data: unknown) => void, onBroken: (reason: string) => void): Sandbox {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.hidden = true;
  frame.srcdoc = FRAME;
  const loaded = new Promise((resolve) => {
    frame.addEventListener('load', resolve, { once: true });
  });
  const send = (data: unknown) => void loaded.then(() => frame.contentWindow?.postMessage(data, '*'));

  const listen = ({ source, data }: MessageEvent) => {
    if (source !== frame.contentWindow) return;
    if (typeof data?.broken === 'string') onBroken(data.broken);
    else onMessage(data);
  };
  window.addEventListener('message', listen);
  document.body.append(frame);

  return {
    start: send,
    post: send,
    dispose: () => {
      window.removeEventListener('message', listen);
      frame.remove();
    },
  };
}
