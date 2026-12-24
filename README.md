<div align="center">

<img src="public/favicon.svg" alt="JSDecloak" width="120" height="120" />

# JSDecloak

**Beautify. Deobfuscate. Rename.**

A browser workbench for obfuscated JavaScript: pipeline passes, scope-aware renames, no backend.

<br />

<a href="https://jsdecloak.razkom.com" rel="noopener noreferrer" target="_blank" title="Open the hosted JSDecloak app">
  <img
    src="https://img.shields.io/badge/Open_live_app-jsdecloak.razkom.com-4f46e5?style=for-the-badge&logo=googlechrome&logoColor=white&labelColor=1e1b4b"
    alt="Open JSDecloak live app at jsdecloak.razkom.com"
  />
</a>

[![Ko-fi](https://img.shields.io/badge/Ko--fi-Support-ff5e5b?logo=ko-fi&logoColor=white)](https://ko-fi.com/razkom)

<br />

<img src="docs/assets/demo.gif" alt="Screen recording of JSDecloak: obfuscated JavaScript in the input pane, run pipeline, cleaned output, AST drawer, and rename flow" width="840" />

</div>

---

## How it works

1. Drop a `.js` / `.mjs` / `.cjs` / `.ts` file into the input pane, or paste code and set a filename hint for the parser.
2. Open **pipeline** (or **⌘/Ctrl + Shift + P**) and pick which steps run and in what order: formatter, deobfuscation engine, then AST parse and indexing.
3. **⌘/Ctrl + Enter** runs the pipeline in a Web Worker so the UI stays responsive.
4. Use the **rename queue** or **F2** in the output editor to rename one binding at a time; references update together and respect shadowing. A name that would clash with another or break the code is refused. Running the pipeline again keeps your renames.
5. Export a **rename map** (JSON) for reuse on similar files, or save a **project** (`.jsdecloak.json`) that bundles input, renames, pipeline-ish settings, and annotations.

---

## What you get

**Editors:** Monaco on both sides: syntax highlighting, formatting command on the output pane, and rename-in-place on the cleaned code.

**Pipeline:** Reorderable steps with toggles: js-beautify first, then optional deobfuscation, then parse/symbol index. Options cover print width, indent, JSX/TypeScript parse flags, optional **slim AST tree** in the AST tab, and Wakaru “aggressive” mode when that engine is selected.

**Deobfuscation engines:** All client-side; pick one when the deobfuscate step is on:

| Engine | Role |
|--------|------|
| **Webcrack** | Default. Unpacks webpack/browserify-style bundles and applies its own passes; strongest general-purpose choice here. |
| **Synchrony** | Aimed at obfuscator.io-style patterns; often more conservative than Webcrack or Wakaru. |
| **Wakaru** | Broad AST-level restoration; can be the most invasive. If it throws inside the worker, the run **falls back to Webcrack** (check the log). |
| **None** | Skip automated deobfuscation: beautify and parse only, then work manually. |

**Drawer:** Pipeline log, symbol table with reference counts, the list of renames (clear it to go back to the original names on the next run), (when enabled) a compact AST view after parse, and a **console** for trying out JavaScript line by line. Variables carry over from one line to the next. It completes names from what's really there, like the functions of the script you loaded, and shows what a line would give before you press Enter. **Load output** runs the cleaned code in there so you can call its functions; for just a part, select it and right-click › **Run selection in console**.

**Side panels:** **Strings** scan, **annotations** tied to bindings (they survive renames and save with the project), and a **diff** view between raw input and current output.

**Persistence:** Optional autosave in the browser (IndexedDB), session restore, and explicit **Open / Save project** for `.jsdecloak.json`.

---

## Daily puzzle

Each day the workbench opens with a new obfuscated script that accepts exactly one key. Clean it up, work out what it checks, and enter the key above the editors to unlock the write-up and the original source.

The first time you see a puzzle, a short brief explains what to do, then shrinks into the bar above the editors. The **?** in the bar opens it again.

- **Everyone gets the same one**, and it changes at your local midnight. Mondays are easy, weekends are hard.
- **Every past puzzle is in the archive** (the **Daily** button). `/#12` links straight to number 12.
- **Your progress stays in your browser:** solved puzzles, tries, hints and streak in `localStorage`, and your renames and notes for each puzzle with the autosave.
- **Your own files come first.** Paste or drop one and the puzzle steps aside. If you open a puzzle later, your file is kept and the archive has a way back to it.
- **Puzzles are optional.** **Use my own code** puts them away, and JSDecloak opens with an empty editor from then on. **Settings › Open with daily puzzle** brings them back.

New puzzles are written by Claude and tested by [`daily-bot`](daily-bot/README.md) before they're published.

---

## Security note

When **Webcrack** runs (either because you selected it or because another engine failed and the worker fell back), it may **run the string decoder it finds in your input**. That happens in a sandboxed worker with no network and no access to your saved sessions, for 10 seconds at most. Pick the engine **None** if nothing from your input should run at all.

The drawer's **console** runs what you type in the same kind of sandbox. An endless loop there can be stopped without losing anything else. What you're still typing never runs in the console itself. It's only tried in throwaway copies that are stopped after a second at most, so it can't change your variables or keep the console busy.

While the pipeline runs, its button turns into **Stop**. Stopping leaves the output as it was.

---

## Run locally

Requires a current **Node.js**.

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # production build → dist/
npm run preview  # serve dist/
npm run lint
```

---

## Scripts (smoke / checks)

These exercise parsers, renames, engines, or shims without starting Vite:

```bash
node --experimental-vm-modules scripts/smoke.mjs
node scripts/test-webcrack.mjs
node scripts/probe-engines.mjs
node scripts/test-shims.mjs
node scripts/smoke-daily.mjs
node scripts/smoke-console.mjs
```

`scripts/smoke-new.mjs` covers newer project/rename/annotation paths via TypeScript loaded with **jiti**; install `jiti` if you want to run that script.

---

## Keyboard

| Shortcut | Action |
|----------|--------|
| **⌘/Ctrl + Enter** | Run pipeline |
| **⌘/Ctrl + Shift + P** | Open pipeline configuration |
| **F2** | Rename binding at cursor (output pane) |
| **Esc** | Close modal |

---

## Heuristics (rename queue)

Identifiers are scored for the queue using patterns such as:

- `^_0x[a-f0-9]{3,}$` → high score  
- `^\$[a-f0-9]{4,}$` → high score  
- `^_{2,}\w*$` → elevated score  
- Very short names with several references in scope → flagged  

---

## Limitations

- **Large inputs** (hundreds of KB+) can take noticeable time; the UI may warn you.  
- **No cloud sync:** use rename-map export or a saved project file to move work between machines.  
- **Bundle size** is intentionally heavy (Babel, engines, Monaco); this is a specialist tool, not a tiny widget.  

---

## Stack

Vite, React 19, TypeScript, Tailwind CSS 4, Monaco, Babel, webcrack, `@wakaru/unminify`, and `deobfuscator` (Synchrony) in a dedicated worker with Node shims for browser compatibility.
