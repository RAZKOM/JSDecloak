import workerSource from '../workers/console.worker.js?raw';
import type { LogLevel } from '../types';
import { createSandbox } from './sandbox';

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
  /** How long that run took. */
  ms?: number;
}

/** What to find out about code that's still being typed: what it gives, or what can follow it. */
export type About = 'value' | 'members';

/** Something that can be typed next. */
export interface Suggestion {
  name: string;
  type: 'function' | 'class' | 'value';
  /** A function's parameters, or a short form of a value. */
  note: string;
  /** The lower, the closer to what was asked about. */
  level: number;
}

export interface Answer {
  ask: number;
  text?: string;
  members?: Suggestion[];
  /** It can't be looked up, only found out by running some of the script's code. */
  hasToRun?: boolean;
}

/** Code in the sandbox can send messages too, so this makes sure it's an answer. */
export function readAnswer(data: unknown): Answer | null {
  const { ask, text, members, hasToRun } = (data ?? {}) as Partial<Record<keyof Answer, unknown>>;
  if (typeof ask !== 'number') return null;
  return {
    ask,
    hasToRun: hasToRun === true,
    ...(typeof text === 'string' ? { text } : {}),
    ...(Array.isArray(members) ? { members: members.filter((m) => typeof m?.name === 'string' && typeof m.note === 'string') } : {}),
  };
}

export interface ConsoleSandbox {
  run: (run: number, job: SandboxJob) => void;
  /**
   * Looks something up without running any of the script's code. An empty path is for the names an
   * expression can start with. Null if there's no answer soon, like while something is running.
   */
  look: (about: About, path: readonly string[]) => Promise<Answer | null>;
  /** Stops whatever is running. The variables go with it. */
  restart: () => void;
  dispose: () => void;
}

const LOOK_MS = 1_000;

/** Where the console tab runs code. */
export function createConsoleSandbox(onMessage: (message: SandboxMessage) => void): ConsoleSandbox {
  let lastAsk = 0;
  const waiting = new Map<number, (answer: Answer | null) => void>();
  const sandbox = createSandbox(
    (data) => {
      const answer = readAnswer(data);
      if (answer) return waiting.get(answer.ask)?.(answer);
      const message = data as SandboxMessage | null | undefined;
      if (message?.text === null || typeof message?.text === 'string') onMessage(message);
    },
    (reason) => onMessage({ level: 'err', text: `the console can't run in this browser: ${reason}`, run: Infinity }),
  );
  sandbox.start(workerSource);

  return {
    run: (run, { code, hasValue, answer }) => sandbox.post({ run, code, hasValue, answer }),
    look: (about, path) => new Promise((resolve) => {
      const ask = ++lastAsk;
      const finish = (answer: Answer | null) => {
        window.clearTimeout(timer);
        waiting.delete(ask);
        resolve(answer);
      };
      const timer = window.setTimeout(() => finish(null), LOOK_MS);
      waiting.set(ask, finish);
      sandbox.post({ ask, about, path });
    }),
    restart: () => sandbox.start(workerSource),
    dispose: sandbox.dispose,
  };
}
