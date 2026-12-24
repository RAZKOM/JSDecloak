/**
 * The console tab's worker: runs a line and describes what came out. Plain JavaScript, because
 * utils/consoleSandbox.ts loads it as text. It's cut off from the site, so it can't import anything.
 */
((self) => {
  // Local copies, so a line like `let Map = 5` can't break the console itself.
  const { Array, ArrayBuffer, Date, Error, Function, JSON, Map, Object, RegExp, Set, String } = self;
  const evaluate = self.eval;
  const send = self.postMessage.bind(self);

  const MAX_LINES = 1_000; // printed by one run
  const MAX_ITEMS = 1_000; // shown of one value, counting what's nested in it
  const MAX_CHARS = 100_000;

  /** A value as one piece of text, much like the browser's console shows it. */
  function inspect(value) {
    const parents = [];
    let room = MAX_ITEMS;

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
      if (typeof v === 'string') return JSON.stringify(v);
      if (typeof v === 'bigint') return `${v}n`;
      if (typeof v === 'function') return parents.length > 0 ? `ƒ ${v.name}()` : Function.prototype.toString.call(v);
      if (v === null || typeof v !== 'object') return Object.is(v, -0) ? '-0' : String(v);
      if (v instanceof Error) return `${v.name}: ${v.message}`;
      if (v instanceof RegExp || v instanceof Date) return String(v);
      if (parents.includes(v)) return '[circular]';
      parents.push(v);
      const text = showObject(v);
      parents.pop();
      return text;
    };

    const showObject = (v) => {
      const type = Object.getPrototypeOf(v)?.constructor?.name ?? '';
      if (Array.isArray(v)) return `[${list(v.length, (i) => show(v[i]))}]`;
      if (ArrayBuffer.isView(v) && 'length' in v) return `${type}(${v.length}) [${list(v.length, (i) => show(v[i]))}]`;
      if (v instanceof Set || v instanceof Map) {
        const items = [...v];
        const item = v instanceof Map ? (i) => `${show(items[i][0])} => ${show(items[i][1])}` : (i) => show(items[i]);
        return `${type}(${v.size}) {${list(items.length, item)}}`;
      }
      const keys = Object.keys(v);
      const body = list(keys.length, (i) => {
        const key = /^([a-z_$][\w$]*|\d+)$/i.test(keys[i]) ? keys[i] : JSON.stringify(keys[i]);
        const property = Object.getOwnPropertyDescriptor(v, keys[i]);
        return `${key}: ${property.get ? '(getter)' : show(property.value)}`;
      });
      return `${type && type !== 'Object' ? `${type} ` : ''}{${body}}`;
    };

    return show(value);
  }

  const clip = (text) =>
    text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}… ${text.length - MAX_CHARS} more characters` : text;

  let printed = 0;
  function print(level, values) {
    printed++;
    if (printed <= MAX_LINES) {
      send({ level, text: clip(values.map((v) => (typeof v === 'string' ? v : inspect(v))).join(' ')) });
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

  self.addEventListener('message', ({ data: { run, code, hasValue, answer } }) => {
    printed = 0;
    restoreConsole();
    try {
      const value = evaluate(code);
      send({ run, level: 'ok', text: answer ?? (value === undefined && !hasValue ? null : clip(inspect(value))) });
    } catch (e) {
      send({ run, level: 'err', text: clip(inspect(e)) });
    }
  });
})(self);
