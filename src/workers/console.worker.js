/**
 * The console tab's worker: runs a line and describes what came out. Plain JavaScript, because
 * utils/consoleSandbox.ts loads it as text. It's cut off from the site, so it can't import anything.
 *
 * It also answers questions about code that's still being typed. The console itself only looks things
 * up for that, and never runs any of the script's own code. What has to run goes to a copy of the
 * console, see utils/consoleTryouts.ts.
 */
((self) => {
  // Local copies, so a line like `let Map = 5` can't break the console itself.
  const { Array, ArrayBuffer, BigInt, Date, Error, Function, JSON, Map, Math, Object, Proxy, Reflect, RegExp, Set, String, WeakMap } = self;
  const { defineProperty, getOwnPropertyDescriptor, ownKeys } = Reflect;
  const { now } = Date;
  const evaluate = self.eval;
  const send = self.postMessage.bind(self);

  /** What's behind each proxy. Asking the proxy itself about anything would run its traps. */
  const targets = new WeakMap();
  const { revocable } = Proxy;
  const makeProxy = (target, traps) => {
    const made = revocable(target, traps);
    targets.set(made.proxy, target);
    return made;
  };
  Proxy.revocable = makeProxy;
  self.Proxy = new Proxy(Proxy, { construct: (_, [target, traps]) => makeProxy(target, traps).proxy });

  /** The globals there were before the first line, to know which ones are the script's. */
  const standard = new Map();
  for (let at = self; at; at = Object.getPrototypeOf(at)) {
    for (const name of Object.getOwnPropertyNames(at)) {
      if (!standard.has(name)) standard.set(name, getOwnPropertyDescriptor(at, name).value);
    }
  }

  /** The built-in methods that this file needs. */
  const builtIns = [
    Array, ArrayBuffer, JSON, Object, Reflect,
    ...[Array, Date, Function, Map, RegExp, Set, String, WeakMap].map(({ prototype }) => prototype),
  ].flatMap((holder) => ownKeys(holder).map((key) => ({ holder, key, property: getOwnPropertyDescriptor(holder, key) })));

  /**
   * Does something with the built-in methods as they were at first. A script may have replaced them,
   * or someone may have, to see when it calls them. Neither should notice the console.
   */
  function undisturbed(work) {
    const replaced = [];
    for (let i = 0; i < builtIns.length; i++) {
      const { holder, key, property } = builtIns[i];
      const theirs = getOwnPropertyDescriptor(holder, key);
      if (theirs?.value === property.value && theirs?.get === property.get) continue;
      if (defineProperty(holder, key, property)) replaced[replaced.length] = { holder, key, theirs };
    }
    try {
      return work();
    } finally {
      for (let i = 0; i < replaced.length; i++) {
        const { holder, key, theirs } = replaced[i];
        if (theirs) defineProperty(holder, key, theirs);
        else delete holder[key];
      }
    }
  }

  // From here to `answer`, everything counts on being called by `undisturbed`.

  const sourceOf = (fn) => Function.prototype.toString.call(fn);
  const isBuiltIn = (fn) => /\[native code\]\s*\}$/.test(sourceOf(fn).slice(-30));
  const isClass = (fn) => /^class\b/.test(sourceOf(fn));

  /** Stands for a value that only running some of the script's code would tell. */
  const HAS_TO_RUN = {};

  /** What `value[key]` gives. */
  function look(value, key) {
    if (value === null || value === undefined) return undefined;
    for (let at = Object(value); at; at = Object.getPrototypeOf(at)) {
      if (targets.has(at)) return HAS_TO_RUN;
      const property = getOwnPropertyDescriptor(at, key);
      if (!property) continue;
      const { get } = property;
      if (!get) return property.value;
      // A function that was bound to something looks built in too, but it isn't called "get …".
      const isSafe = !targets.has(get) && isBuiltIn(get) && /^get /.test(getOwnPropertyDescriptor(get, 'name')?.value);
      return isSafe ? get.call(value) : HAS_TO_RUN;
    }
    return undefined;
  }

  /** A property that should be text, like a name. Empty if it's anything else. */
  function textAt(value, key) {
    const text = look(value, key);
    return typeof text === 'string' ? text : '';
  }

  const typeOf = (value) => textAt(look(Object.getPrototypeOf(value), 'constructor'), 'name');

  const MAX_LINES = 1_000; // printed by one run
  const MAX_ITEMS = 1_000; // shown of one value, counting what's nested in it
  const MAX_CHARS = 100_000;

  /** A value as one piece of text, much like the browser's console shows it. */
  function inspect(value, room = MAX_ITEMS, maxText = Infinity) {
    const parents = [];

    const list = (length, item) => {
      const shown = [];
      for (let i = 0; i < length; i++) {
        if (room-- <= 0) {
          shown.push(`… ${length - i} more`);
          break;
        }
        shown.push(item(i));
      }
      return shown.join(', ');
    };

    const show = (v) => {
      if (typeof v === 'string') return JSON.stringify(v.length > maxText ? `${v.slice(0, maxText)}…` : v);
      if (typeof v === 'bigint') return `${v}n`;
      if (targets.has(v)) return `Proxy ${show(targets.get(v))}`;
      if (typeof v === 'function') return parents.length > 0 ? `ƒ ${textAt(v, 'name')}()` : sourceOf(v);
      if (v === null || typeof v !== 'object') return Object.is(v, -0) ? '-0' : String(v);
      if (parents.includes(v)) return '[circular]';
      parents.push(v);
      let text;
      try {
        text = showObject(v);
      } catch {
        // It only looks like one of its kind, such as Object.create(Date.prototype).
        text = `${typeOf(v)} {}`;
      }
      parents.pop();
      return text;
    };

    const showObject = (v) => {
      const type = typeOf(v);
      const property = (key) => {
        const { get, value: inside } = getOwnPropertyDescriptor(v, key) ?? {};
        return get ? '(getter)' : show(inside);
      };
      if (v instanceof Error) return `${textAt(v, 'name') || type}: ${textAt(v, 'message')}`;
      if (v instanceof RegExp) return RegExp.prototype.toString.call(v);
      if (v instanceof Date) return Date.prototype.toString.call(v);
      if (Array.isArray(v)) return `[${list(v.length, property)}]`;
      if (ArrayBuffer.isView(v) && 'length' in v) return `${type}(${v.length}) [${list(v.length, property)}]`;
      if (v instanceof Set || v instanceof Map) {
        const items = [...v];
        const item = v instanceof Map ? (i) => `${show(items[i][0])} => ${show(items[i][1])}` : (i) => show(items[i]);
        return `${type}(${v.size}) {${list(items.length, item)}}`;
      }
      const keys = Object.keys(v);
      const body = list(keys.length, (i) => {
        const key = /^([a-z_$][\w$]*|\d+)$/i.test(keys[i]) ? keys[i] : JSON.stringify(keys[i]);
        return `${key}: ${property(keys[i])}`;
      });
      return `${type && type !== 'Object' ? `${type} ` : ''}{${body}}`;
    };

    return show(value);
  }

  const clip = (text) =>
    text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}… ${text.length - MAX_CHARS} more characters` : text;

  /** `(a, b)`, as it's written. Built-in functions don't say. */
  function parametersOf(fn) {
    if (isBuiltIn(fn)) return '';
    const [, list, single] = /^(?:async\b\s*)?(?:function\b\s*)?\*?\s*[\w$]*\s*\(([^()]*)\)|^(?:async\s+)?([\w$]+)\s*=>/.exec(sourceOf(fn)) ?? [];
    const names = (list ?? single ?? '…').replace(/\s+/g, ' ').trim();
    return `(${names.length > 80 ? `${names.slice(0, 80)}…` : names})`;
  }

  /** A value in one line, for showing it before anyone asked. */
  function brief(value) {
    if (typeof value !== 'function' || targets.has(value)) return inspect(value, 100, 500).slice(0, 500);
    const name = textAt(value, 'name');
    return isClass(value) ? `class ${name}` : `ƒ ${name}${parametersOf(value) || '()'}`;
  }

  /** Something to suggest. The lower its level, the closer it is to what was asked about. */
  function describe(holder, name, level) {
    const { value } = getOwnPropertyDescriptor(holder, name);
    if (typeof value === 'function') {
      const type = isClass(value) || (isBuiltIn(value) && /^[A-Z]/.test(name)) ? 'class' : 'function';
      return { name, level, type, note: type === 'class' ? '' : parametersOf(value) };
    }
    return { name, level, type: 'value', note: level > 0 || value === undefined ? '' : brief(value).slice(0, 60) };
  }

  const MAX_MEMBERS = 5_000;

  /** What can follow the dot after a value: its own properties, then what it inherits. */
  function membersOf(value) {
    const found = new Map();
    if (value === null || value === undefined) return [];
    for (let at = Object(value), level = 0; at; at = Object.getPrototypeOf(at), level++) {
      while (targets.has(at)) at = targets.get(at);
      // Asking a long list for its names would give every index.
      const isList = Array.isArray(at) || ArrayBuffer.isView(at) || at instanceof String;
      for (const name of isList && at.length > 1_000 ? ['length'] : Object.getOwnPropertyNames(at)) {
        if (found.size >= MAX_MEMBERS) return [...found.values()];
        if (!found.has(name) && !/^\d+$/.test(name)) found.set(name, describe(at, name, level));
      }
    }
    return [...found.values()];
  }

  /** What a name can be at the start of an expression: the script's first, then what every worker has. */
  function globals() {
    const found = new Map();
    for (let at = self; at && at !== Object.prototype; at = Object.getPrototypeOf(at)) {
      for (const name of Object.getOwnPropertyNames(at)) {
        if (found.has(name)) continue;
        const isStandard = standard.has(name) && Object.is(standard.get(name), getOwnPropertyDescriptor(at, name).value);
        found.set(name, describe(at, name, isStandard ? 1 : 0));
      }
    }
    return [...found.values()];
  }

  /** Follows `list.length` and the like. */
  function follow(path) {
    let value = self;
    for (const key of path) {
      value = look(value, key);
      if (value === HAS_TO_RUN) break;
    }
    return value;
  }

  function answer({ ask, about, path, code }) {
    try {
      const value = path ? undisturbed(() => follow(path)) : evaluate(code);
      return undisturbed(() => {
        if (value === HAS_TO_RUN) return { ask, hasToRun: true };
        if (about === 'members') return { ask, members: value === self ? globals() : membersOf(value) };
        return { ask, text: value === undefined ? undefined : brief(value) };
      });
    } catch {
      // Half-typed code mostly doesn't work yet.
      return { ask };
    }
  }

  /** This is a copy, which nobody sees the output of. */
  let isCopy = false;

  let printed = 0;
  function print(level, values) {
    if (isCopy) return;
    printed++;
    if (printed <= MAX_LINES) {
      send({ level, text: undisturbed(() => clip(values.map((v) => (typeof v === 'string' ? v : inspect(v))).join(' '))) });
    } else if (printed === MAX_LINES + 1) {
      send({ level: 'warn', text: `… not showing more than ${MAX_LINES} lines` });
    }
  }

  const { console } = self;
  const levels = { log: 'info', info: 'info', debug: 'info', dir: 'info', table: 'info', warn: 'warn', error: 'err' };
  /** Obfuscated scripts like to switch the console off, so every run starts with a working one. */
  function restoreConsole() {
    self.console = console;
    for (const method of Object.keys(levels)) {
      console[method] = (...values) => print(levels[method], values);
    }
  }

  // Whatever goes wrong after a run is over, like in a timer or a promise.
  self.addEventListener('error', (e) => {
    e.preventDefault();
    print('err', [e.error]);
  });
  self.addEventListener('unhandledrejection', (e) => {
    e.preventDefault();
    print('err', [e.reason]);
  });

  /** Timers that a script has set in a copy, and whether they go off in this one. */
  const timers = new Map();
  let lastTimer = 0;
  let timersGoOff = false;

  /**
   * Turns this into a copy, of one of two kinds. They have different clocks and dice, and in one
   * timers never go off while in the other they do at once. So an answer that both agree on
   * doesn't depend on any of that.
   */
  function becomeCopy(kind) {
    isCopy = true;
    timersGoOff = kind === 1;
    const { random } = Math;
    Math.random = () => (kind === 0 ? random() / 50 : 1 - random() / 50);
    self.crypto.getRandomValues = (list) => list.fill(typeof list[0] === 'bigint' ? BigInt(-kind) : -kind);
    self.setTimeout = self.setInterval = (callback, _delay, ...values) => {
      const id = (kind + 1) * 1_000_000 + ++lastTimer;
      timers.set(id, () => (typeof callback === 'function' ? callback(...values) : evaluate(callback)));
      return id;
    };
    self.clearTimeout = self.clearInterval = (id) => void timers.delete(id);
    if (kind === 0) return;
    // A different year, month, weekday, hour, minute and second.
    const LATER = 41_234_567_891;
    Date.now = () => now() + LATER;
    self.Date = new Proxy(Date, {
      apply: () => new Date(now() + LATER).toString(),
      construct: (_, values, newTarget) => Reflect.construct(Date, values.length > 0 ? values : [now() + LATER], newTarget),
    });
    const { performance } = self;
    const elapsed = performance.now.bind(performance);
    performance.now = () => elapsed() + LATER;
  }

  /** What a copy does with a line that the console has run: the same again, without showing anything. */
  function repeat(code) {
    try {
      evaluate(code);
    } catch { /* The console has shown this one. */ }
    let left = 100;
    for (const [id, callback] of timers) {
      if (!timersGoOff || left-- === 0) break;
      timers.delete(id);
      try {
        callback();
      } catch { /* Same here. */ }
    }
  }

  self.addEventListener('message', ({ data }) => {
    if ('copy' in data) return becomeCopy(data.copy);
    if ('ask' in data) return send(answer(data));
    const { run, code, hasValue, answer: loaded } = data;
    undisturbed(restoreConsole);
    if (isCopy) return repeat(code);
    printed = 0;
    const show = (value) => undisturbed(() => clip(inspect(value)));
    const start = now();
    try {
      const value = evaluate(code);
      const ms = now() - start;
      send({ run, ms, level: 'ok', text: loaded ?? (value === undefined && !hasValue ? null : show(value)) });
    } catch (e) {
      send({ run, ms: now() - start, level: 'err', text: show(e) });
    }
  });
})(self);
