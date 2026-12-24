import workerSource from '../workers/console.worker.js?raw';
import { readAnswer, type About, type Answer } from './consoleSandbox';
import { createSandbox } from './sandbox';

/** Something the console has run, and how long that took. */
export interface PastRun {
  code: string;
  ms: number;
}

/** How long an answer may take. By then it's an endless loop, or not worth waiting for while typing. */
const ANSWER_MS = 1_000;
/** How long it may take to run everything again first. A script that needs more is left alone. */
const CATCH_UP_MS = 2_000;

/** One question at a time, each to a worker that's new and has run the same lines as the console. */
function createCopy(kind: 0 | 1) {
  let lastAsk = 0;
  let finish: (answer: Answer | null) => void = () => {};
  const sandbox = createSandbox((data) => {
    const answer = readAnswer(data);
    if (answer?.ask === lastAsk) finish(answer);
  }, () => finish(null));

  return {
    /** Null if it takes too long, or another question comes in between. */
    ask(about: About, past: readonly PastRun[], code: string): Promise<Answer | null> {
      finish(null);
      const catchUp = 3 * past.reduce((sum, { ms }) => sum + ms, 0);
      if (catchUp > CATCH_UP_MS) return Promise.resolve(null);
      return new Promise((resolve) => {
        const timer = window.setTimeout(() => finish(null), ANSWER_MS + catchUp);
        finish = (answer) => {
          window.clearTimeout(timer);
          finish = () => {};
          // An empty worker takes its place, so nothing is left running.
          sandbox.start('');
          resolve(answer);
        };
        sandbox.start(workerSource);
        sandbox.post({ copy: kind });
        for (const { code } of past) sandbox.post({ code });
        sandbox.post({ ask: ++lastAsk, about, code });
      });
    },
    dispose() {
      finish(null);
      sandbox.dispose();
    },
  };
}

export interface ConsoleTryouts {
  /** Runs this code to find out. Null if it can't be told, like when it depends on the time. */
  ask: (about: About, past: readonly PastRun[], code: string) => Promise<Answer | null>;
  dispose: () => void;
}

/**
 * Tries out code that's still being typed, in copies of the console that are thrown away after
 * each try. So it can't change anything in the console itself, or keep it busy.
 */
export function createConsoleTryouts(): ConsoleTryouts {
  const values = [createCopy(0), createCopy(1)];
  const members = createCopy(0);
  return {
    async ask(about, past, code) {
      if (about === 'members') return members.ask(about, past, code);
      const [one, other] = await Promise.all(values.map((copy) => copy.ask(about, past, code)));
      return one?.text === other?.text ? one : null;
    },
    dispose: () => {
      for (const copy of [...values, members]) copy.dispose();
    },
  };
}
