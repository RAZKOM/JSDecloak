/** Days are plain YYYY-MM-DD strings, which also sort correctly. */

export function localDay(date = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export function addDays(day, count) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

/**
 * Days that still need a puzzle, from the end of the published run up to `runway` days ahead.
 * Days missed while the bot was off are skipped, not backfilled.
 */
export function daysToFill(puzzles, today, runway) {
  const last = puzzles.at(-1)?.date ?? '';
  const end = addDays(today, runway);
  const days = [];
  for (let day = last >= today ? addDays(last, 1) : today; day <= end; day = addDays(day, 1)) days.push(day);
  return days;
}

const BY_WEEKDAY = ['hard', 'easy', 'easy', 'medium', 'medium', 'medium', 'hard'];

/** Easy at the start of the week, hard at the weekend. */
export function difficultyFor(day) {
  return BY_WEEKDAY[new Date(`${day}T12:00:00Z`).getUTCDay()];
}
