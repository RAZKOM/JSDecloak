/**
 * The daily puzzles: static files under public/daily, written ahead of time by daily-bot.
 * index.json has one row per puzzle; each puzzle's code and sealed write-up is its own file.
 */

export type Difficulty = 'easy' | 'medium' | 'hard';

export interface PuzzleRow {
  id: number;
  /** YYYY-MM-DD. The puzzle comes out when this day starts for the visitor, like Wordle. */
  date: string;
  title: string;
  difficulty: Difficulty;
  blurb: string;
}

export interface Vault {
  iterations: number;
  foldCase: boolean;
  salt: string;
  iv: string;
  data: string;
}

export interface Puzzle extends PuzzleRow {
  code: string;
  hints: string[];
  vault: Vault;
}

const DIFFICULTIES: readonly string[] = ['easy', 'medium', 'hard'] satisfies Difficulty[];

export function dayKey(date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** `YYYY-MM-DD` as a local date, so formatting it never slips a day. */
export function dayToDate(day: string): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date);
}

function isRow(value: unknown): value is PuzzleRow {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    Number.isInteger(v.id) &&
    typeof v.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.date) &&
    typeof v.title === 'string' &&
    typeof v.blurb === 'string' &&
    typeof v.difficulty === 'string' && DIFFICULTIES.includes(v.difficulty)
  );
}

/** Oldest first. Rows that don't make sense are dropped rather than breaking the page. */
export function parseCatalog(raw: unknown): PuzzleRow[] {
  const puzzles = (raw as { puzzles?: unknown } | null)?.puzzles;
  if (!Array.isArray(puzzles)) throw new Error('unexpected catalog format');
  return puzzles.filter(isRow).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
}

/** Puzzles that are out by `today`. Later ones are already on the server, but nobody needs spoilers. */
export function releasedBy(rows: PuzzleRow[], today: string): PuzzleRow[] {
  return rows.filter((row) => row.date <= today);
}

async function fetchJson(file: string, init: RequestInit): Promise<unknown> {
  const response = await fetch(`${import.meta.env.BASE_URL}daily/${file}`, { ...init, signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
  return response.json();
}

export async function fetchCatalog(): Promise<PuzzleRow[]> {
  // Revalidate, so a new day's puzzle isn't hidden behind a cached index.
  return parseCatalog(await fetchJson('index.json', { cache: 'no-cache' }));
}

export async function fetchPuzzle(id: number): Promise<Puzzle> {
  return (await fetchJson(`${String(id).padStart(4, '0')}.json`, {})) as Puzzle;
}

export const puzzleFileName = (id: number): string => `daily-${id}.js`;

/**
 * Whether the input pane still holds this puzzle, edited or reformatted, rather than other code
 * pasted over it. Goes by the obfuscated names, which survive both.
 */
export function holdsPuzzle(input: string, puzzle: Puzzle): boolean {
  const names = [...new Set(puzzle.code.match(/_0x[0-9a-f]{4,}/g))].slice(0, 12);
  if (names.length === 0) return input === puzzle.code;
  return names.filter((name) => input.includes(name)).length >= names.length / 2;
}
