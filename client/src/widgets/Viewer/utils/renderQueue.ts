// Shared render scheduler for PDF pages.
//
// Two responsibilities:
// 1. Bounded concurrency — pages enqueue their page.render() work instead of
//    running it immediately. At most MAX_CONCURRENT renders run at once;
//    pending jobs are dequeued in priority order (current > visible >
//    adjacent). Re-enqueueing the same key replaces the pending job, so a
//    fast scroll can't stampede the PDF worker with stale requests.
// 2. Canvas memory bound — a module-level LRU of rendered pages capped at
//    MAX_RENDERED_PAGES. When the cap is exceeded the least recently
//    rendered page's backing store is freed via its registered evictor
//    (evictors refuse while the page is visible/current).

export const RenderPriority = {
  current: 0,
  visible: 1,
  adjacent: 2,
} as const;

const MAX_CONCURRENT = 2;
const MAX_RENDERED_PAGES = 15;

interface QueuedRender {
  cancelled: boolean;
  key: symbol;
  priority: number;
  run: () => Promise<void>;
}

const pending: QueuedRender[] = [];
let runningCount = 0;

// LRU of rendered pages — index 0 is least recently rendered
const renderedLru: symbol[] = [];
const evictors = new Map<symbol, () => boolean>();

const pump = (): void => {
  while (runningCount < MAX_CONCURRENT) {
    const job = pending.shift();
    if (!job) return;
    if (job.cancelled) continue;

    runningCount++;
    void Promise.resolve(job.run())
      .catch(() => {
        // Individual render failures are handled by the caller
      })
      .finally(() => {
        runningCount--;
        pump();
      });
  }
};

const evictIfNeeded = (): void => {
  while (renderedLru.length > MAX_RENDERED_PAGES) {
    let evicted = false;
    // Skip pages whose evictor refuses (visible, selected, or rendering)
    for (let i = 0; i < renderedLru.length; i++) {
      const evict = evictors.get(renderedLru[i]);
      if (evict?.()) {
        renderedLru.splice(i, 1);
        evicted = true;
        break;
      }
    }
    if (!evicted) return;
  }
};

/** Enqueue a page render. A pending job for the same key is superseded. */
export const enqueueRender = (key: symbol, priority: number, run: () => Promise<void>): void => {
  for (const job of pending) {
    if (job.key === key) job.cancelled = true;
  }
  pending.push({ key, priority, run, cancelled: false });
  pending.sort((a, b) => a.priority - b.priority);
  pump();
};

/** Record a completed render so the page participates in LRU eviction. */
export const markRendered = (key: symbol): void => {
  const idx = renderedLru.indexOf(key);
  if (idx !== -1) renderedLru.splice(idx, 1);
  renderedLru.push(key);
  evictIfNeeded();
};

/**
 * Register a page's evictor — called when memory pressure requires freeing
 * the page's canvas backing store. Return true if the eviction happened.
 */
export const registerEvictor = (key: symbol, evict: () => boolean): void => {
  evictors.set(key, evict);
};

/** Drop a page from the queue, LRU and evictor registry (unmount/doc swap). */
export const unregisterPage = (key: symbol): void => {
  for (const job of pending) {
    if (job.key === key) job.cancelled = true;
  }
  const idx = renderedLru.indexOf(key);
  if (idx !== -1) renderedLru.splice(idx, 1);
  evictors.delete(key);
};
