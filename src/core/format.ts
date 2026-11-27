/**
 * Display formatting shared by the app and the reports.
 *
 * Kept in `core` and free of platform imports so the rules are unit-tested
 * once. Small as these are, formatting written inline at each call site is
 * where "1 runs" and a cost delta with no minus sign came from, and where a
 * probability multiplied by 100 is one preset change away from printing
 * "7.000000000000001%".
 */

/** `1 run`, `2 runs`. Pass `many` for irregular plurals. */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * A 0..1 ratio as a percentage. Rounds, because binary floating point cannot
 * represent most decimal fractions: 0.07 * 100 is 7.000000000000001.
 */
export function formatPercent(ratio: number, fractionDigits = 0): string {
  if (!Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(fractionDigits)}%`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(ms < 10_000 ? 2 : 1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1_000);
  return seconds === 60 ? `${minutes + 1}m 0s` : `${minutes}m ${seconds}s`;
}

/**
 * A signed USD difference. The sign is explicit in both directions — a saving
 * printed without its minus reads as a cost.
 */
export function formatUsdDelta(delta: number): string {
  if (!Number.isFinite(delta) || Math.abs(delta) < 0.00005) return '±$0.0000';
  return `${delta > 0 ? '+' : '−'}$${Math.abs(delta).toFixed(4)}`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function startOfDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function clock(timestamp: number): string {
  const date = new Date(timestamp);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * When something happened, at the precision a person wants at that distance:
 * "just now", "12m ago", "Today 14:02", "Yesterday 09:15", "3 Mar 14:02".
 */
export function formatWhen(timestamp: number, now: number = Date.now()): string {
  const elapsed = now - timestamp;
  if (elapsed < 0) return clock(timestamp);
  if (elapsed < MINUTE) return 'just now';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m ago`;

  const today = startOfDay(now);
  if (timestamp >= today) return `Today ${clock(timestamp)}`;
  if (timestamp >= today - DAY) return `Yesterday ${clock(timestamp)}`;

  const date = new Date(timestamp);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  return sameYear ? `${day} ${clock(timestamp)}` : `${day} ${date.getFullYear()}`;
}

/** Collapses whitespace and trims to `max` characters with an ellipsis. */
export function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}
