import { describe, expect, it, vi } from 'vitest';

import { CancelledError } from '../taxonomy';
import { Deadline, IdleTimeoutError, IdleWatchdog, TimeoutError, withTimeout } from './timeout';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('withTimeout', () => {
  it('resolves when the work finishes in time', async () => {
    await expect(withTimeout(async () => 'done', 100, 'tool')).resolves.toBe('done');
  });

  it('rejects with a timeout-classified error when it does not', async () => {
    const promise = withTimeout(async () => wait(200), 20, 'tool:getWeather');
    await expect(promise).rejects.toBeInstanceOf(TimeoutError);
    await expect(promise).rejects.toMatchObject({ taxonomy: 'timeout' });
  });

  it('aborts the inner operation so it stops consuming resources', async () => {
    let aborted = false;
    await expect(
      withTimeout(
        async (signal) => {
          signal.addEventListener('abort', () => {
            aborted = true;
          });
          await wait(200);
        },
        20,
        'tool',
      ),
    ).rejects.toBeInstanceOf(TimeoutError);
    expect(aborted).toBe(true);
  });

  it('surfaces an already-cancelled outer signal without running the work', async () => {
    const controller = new AbortController();
    controller.abort();
    const fn = vi.fn();
    await expect(withTimeout(fn, 100, 'tool', controller.signal)).rejects.toBeInstanceOf(
      CancelledError,
    );
    expect(fn).not.toHaveBeenCalled();
  });

  it('settles on cancellation even when the work ignores its signal', async () => {
    const controller = new AbortController();
    const startedAt = Date.now();

    // Work that cannot observe an abort — the case that used to leave Stop
    // waiting out the whole timeout.
    const pending = withTimeout(() => wait(5_000), 5_000, 'tool', controller.signal);
    setTimeout(() => controller.abort(), 15);

    await expect(pending).rejects.toBeInstanceOf(CancelledError);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it('reports the timeout itself, not the error the aborted work threw', async () => {
    const pending = withTimeout(
      (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('socket closed')));
        }),
      20,
      'tool:getWeather',
    );
    await expect(pending).rejects.toThrow(/tool:getWeather timed out after 20ms/);
  });
});

describe('IdleWatchdog', () => {
  it('fires when no data arrives within the idle window', async () => {
    const onIdle = vi.fn();
    const watchdog = new IdleWatchdog(30, onIdle, 'stream');
    watchdog.start();

    await wait(60);
    expect(onIdle).toHaveBeenCalledTimes(1);
    expect(onIdle.mock.calls[0][0]).toBeInstanceOf(IdleTimeoutError);
    watchdog.stop();
  });

  it('does not fire while chunks keep arriving, however long the stream runs', async () => {
    const onIdle = vi.fn();
    const watchdog = new IdleWatchdog(50, onIdle, 'stream');
    watchdog.start();

    // Total duration (160ms) far exceeds the idle window (50ms). A
    // total-duration cap would have killed this healthy stream; the gap-based
    // watchdog leaves it alone, which is the whole point of FR-3.4.
    for (let i = 0; i < 8; i++) {
      await wait(20);
      watchdog.touch();
    }

    expect(onIdle).not.toHaveBeenCalled();
    watchdog.stop();
  });

  it('stops cleanly and never fires afterwards', async () => {
    const onIdle = vi.fn();
    const watchdog = new IdleWatchdog(20, onIdle);
    watchdog.start();
    watchdog.stop();
    await wait(50);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('fires at most once', async () => {
    const onIdle = vi.fn();
    const watchdog = new IdleWatchdog(15, onIdle);
    watchdog.start();
    await wait(30);
    watchdog.touch();
    await wait(30);
    expect(onIdle).toHaveBeenCalledTimes(1);
    watchdog.stop();
  });
});

describe('Deadline', () => {
  it('counts down and expires', () => {
    let now = 0;
    const deadline = new Deadline(1_000, () => now);
    expect(deadline.remainingMs).toBe(1_000);
    now = 400;
    expect(deadline.remainingMs).toBe(600);
    now = 1_500;
    expect(deadline.expired).toBe(true);
    expect(deadline.remainingMs).toBe(0);
  });

  it('clamps a per-operation timeout so it cannot outlive the run', () => {
    let now = 0;
    const deadline = new Deadline(5_000, () => now);
    expect(deadline.clamp(10_000)).toBe(5_000);
    expect(deadline.clamp(1_000)).toBe(1_000);

    now = 4_900;
    // A 10s tool timeout inside 100ms of remaining run budget would let a
    // single tool call blow through the run's wall clock.
    expect(deadline.clamp(10_000)).toBe(100);
  });

  it('never clamps to zero, which would make every call insta-timeout', () => {
    let now = 0;
    const deadline = new Deadline(100, () => now);
    now = 5_000;
    expect(deadline.clamp(1_000)).toBe(1);
  });
});
