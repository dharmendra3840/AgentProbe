/**
 * Monotonic, sortable, dependency-free IDs.
 *
 * Hermes has no `crypto.randomUUID`, and pulling a uuid polyfill into the hot
 * path of a tracer that emits hundreds of spans per run is not worth it. These
 * IDs sort lexicographically by creation time, which is exactly what the trace
 * timeline wants.
 */

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

let counter = Math.floor(Math.random() * 1_000_000);

function randomSuffix(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return out;
}

export function createId(prefix: string): string {
  counter = (counter + 1) % 1_000_000;
  const time = Date.now().toString(36).padStart(9, '0');
  const seq = counter.toString(36).padStart(4, '0');
  return `${prefix}_${time}${seq}${randomSuffix(4)}`;
}

export const newRunId = () => createId('run');
export const newSpanId = () => createId('spn');
export const newSuiteResultId = () => createId('sres');
export const newIdempotencyKey = () => createId('idem');
