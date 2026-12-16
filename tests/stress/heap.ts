/**
 * Heap measurement for the stress tests' leak checks.
 *
 * `process.memoryUsage().heapUsed` without a forced GC counts garbage that V8
 * simply has not collected yet. How much garbage is sitting on the heap at any
 * instant depends on GC scheduling (CPU contention from parallel test workers,
 * concurrent-marking progress, idle time), so a before/after ratio of raw
 * heapUsed is noise, not a leak signal. These helpers force a full GC before
 * sampling so the number is memory that is actually still reachable.
 *
 * `gc` is obtained the same way jest-leak-detector does it, so no
 * `--expose-gc` flag / vitest pool config is needed.
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

const MB = 1024 * 1024;

let gcFn: (() => void) | undefined;

function getGC(): () => void {
  if (gcFn) return gcFn;
  const exposed = (globalThis as { gc?: unknown }).gc;
  if (typeof exposed === 'function') {
    gcFn = exposed as () => void;
    return gcFn;
  }
  setFlagsFromString('--expose-gc');
  const fn: unknown = runInNewContext('gc');
  if (typeof fn !== 'function') {
    // Fail loudly: silently falling back to raw heapUsed is exactly the bug
    // this helper exists to prevent.
    throw new Error('stress heap check: could not obtain gc(); run node with --expose-gc');
  }
  gcFn = fn as () => void;
  return gcFn;
}

/** Raw heapUsed in MB, garbage included (diagnostic only — never assert on it). */
export function rawHeapMB(): number {
  return process.memoryUsage().heapUsed / MB;
}

/**
 * Retained memory in MB after forcing full GCs: heapUsed + arrayBuffers.
 *
 * arrayBuffers is included because typed arrays over 64 bytes keep their
 * backing store off the V8 heap: a 16x16 frame's rgb (768 B) and depth
 * (1 KB) buffers do not show up in heapUsed at all, so a leak of frames would
 * be mostly invisible to heapUsed alone.
 */
export function retainedHeapMB(): number {
  const gc = getGC();
  // Second pass picks up objects only freed once the first pass ran
  // finalizers / cleared weak references.
  gc();
  gc();
  const m = process.memoryUsage();
  return (m.heapUsed + m.arrayBuffers) / MB;
}
