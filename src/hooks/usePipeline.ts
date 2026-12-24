import { useCallback, useEffect, useRef, useState } from 'react';
import type { LogEntry, ParseSummary, PipelineConfig, PipelineResult, RenameOp } from '../types';
import { runDecoder } from '../utils/decoderSandbox';

interface RunState {
  running: boolean;
  step: string | null;
  percent: number;
}

const IDLE: RunState = { running: false, step: null, percent: 0 };

/** Result of a worker rename batch. Mirrors what App.tsx needs to update state. */
export interface RenameBatchResult {
  code: string;
  applied: Array<{ from: string; to: string; scopePath: string; refs: number }>;
  skipped: Array<{ from: string; to: string; reason: string }>;
  summary: ParseSummary | null;
  log: LogEntry[];
}

export interface RenameBatchOp {
  from: string;
  to: string;
  scopePath?: string;
  position?: { line: number; column: number };
}

interface Batch {
  message: { type: 'renameBatch'; jobId: string; input: string; ops: RenameBatchOp[]; config: PipelineConfig };
  resolve: (r: RenameBatchResult) => void;
}

interface Engine {
  worker: Worker;
  /** Ends the worker, and whatever the page is running for it. */
  end: () => void;
}

const failure = (message: string): LogEntry => ({ ts: Date.now(), level: 'err', source: 'worker', message });

/**
 * The worker handles both pipeline `run` jobs and `renameBatch` jobs. We
 * track resolvers per jobId so the two kinds of in-flight work don't
 * cross-resolve each other.
 */
export function usePipeline() {
  const engineRef = useRef<Engine | null>(null);
  const jobIdRef = useRef(0);
  const runsRef = useRef<Map<string, (r: PipelineResult | null) => void>>(new Map());
  const batchesRef = useRef<Map<string, Batch>>(new Map());
  const [run, setRun] = useState<RunState>(IDLE);
  const [renameBusy, setRenameBusy] = useState(false);

  const endEngine = useCallback(() => {
    engineRef.current?.end();
    engineRef.current = null;
  }, []);

  const finishRuns = useCallback((result: PipelineResult | null) => {
    for (const resolve of runsRef.current.values()) resolve(result);
    runsRef.current.clear();
    setRun(IDLE);
  }, []);

  const engine = useCallback((): Worker => {
    if (engineRef.current) return engineRef.current.worker;
    const worker = new Worker(new URL('../workers/pipeline.worker.ts', import.meta.url), {
      type: 'module',
    });
    const ended = new AbortController();
    worker.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (msg.type === 'progress') {
        setRun({ running: true, step: msg.step, percent: msg.percent });
      } else if (msg.type === 'decode') {
        runDecoder(msg.code, ended.signal).then(
          (value) => msg.port.postMessage({ value }),
          (e: Error) => msg.port.postMessage({ error: e.message }),
        );
      } else if (msg.type === 'done') {
        setRun({ running: false, step: null, percent: 100 });
        const resolve = runsRef.current.get(msg.jobId);
        runsRef.current.delete(msg.jobId);
        resolve?.(msg.result);
      } else if (msg.type === 'renameBatchDone') {
        const batch = batchesRef.current.get(msg.jobId);
        batchesRef.current.delete(msg.jobId);
        batch?.resolve({
          code: msg.code,
          applied: msg.applied,
          skipped: msg.skipped,
          summary: msg.summary,
          log: msg.log,
        });
        if (batchesRef.current.size === 0) setRenameBusy(false);
      }
    }, { signal: ended.signal });
    // It didn't load, or ran out of memory. Nothing it was doing will be answered, and the next job gets a new one.
    worker.addEventListener('error', (e) => {
      endEngine();
      const reason = `the worker stopped unexpectedly${e.message ? `: ${e.message}` : ' · reloading the page may help'}`;
      finishRuns({ output: '', log: [failure(reason)], summary: null, failed: true });
      for (const { message, resolve } of batchesRef.current.values()) {
        resolve({
          code: message.input,
          applied: [],
          skipped: message.ops.map(({ from, to }) => ({ from, to, reason })),
          summary: null,
          log: [failure(reason)],
        });
      }
      batchesRef.current.clear();
      setRenameBusy(false);
    }, { signal: ended.signal });
    engineRef.current = {
      worker,
      end: () => {
        worker.terminate();
        ended.abort();
      },
    };
    return worker;
  }, [endEngine, finishRuns]);

  useEffect(() => {
    engine();
    return endEngine;
  }, [engine, endEngine]);

  /** Runs the pipeline and makes the renames again on what comes out. Null if it was stopped. */
  const execute = useCallback((input: string, config: PipelineConfig, renames: RenameOp[]): Promise<PipelineResult | null> => {
    return new Promise((resolve) => {
      const jobId = String(++jobIdRef.current);
      runsRef.current.set(jobId, resolve);
      setRun({ running: true, step: 'init', percent: 0 });
      engine().postMessage({ type: 'run', input, config, renames, jobId });
    });
  }, [engine]);

  const renameBatch = useCallback(
    (input: string, ops: RenameBatchOp[], config: PipelineConfig): Promise<RenameBatchResult> => {
      return new Promise((resolve) => {
        const message = { type: 'renameBatch' as const, jobId: String(++jobIdRef.current), input, ops, config };
        batchesRef.current.set(message.jobId, { message, resolve });
        setRenameBusy(true);
        engine().postMessage(message);
      });
    },
    [engine],
  );

  /** Ends a run that takes too long. A busy worker doesn't listen, so it's replaced. */
  const stop = useCallback(() => {
    endEngine();
    finishRuns(null);
    // Renames that were waiting for the run to finish.
    for (const { message } of batchesRef.current.values()) engine().postMessage(message);
  }, [endEngine, finishRuns, engine]);

  return { run, renameBusy, execute, renameBatch, stop };
}
