# PDF Viewer Zoom Refactoring Plan

**Scope:** `src/widgets/Viewer/ui/Viewer/Viewer.tsx`, `src/widgets/Viewer/ui/ViewPage/ViewPage.tsx`, `src/widgets/Viewer/hooks/useZoomToMouse.ts`, `src/widgets/Viewer/hooks/useZoomToPinch.ts`

**Problem statement:** During wheel/pinch zoom the PDF page is first scaled as a bitmap, then re-rendered at full resolution once a threshold is crossed. The re-render causes visible layout jumps, and zoom-to-mouse anchoring is not smooth.

---

## Part 1 — Current Implementation Review

### 1.1 Rendering pipeline (`ViewPage.tsx`)

Each page is a `<canvas>` with two separately-managed sizes:

- **CSS size** (`canvas.style.width/height`) — determines layout. Set imperatively to `viewport.width/height` at the current `scale`.
- **Backing store** (`canvas.width/height`) — `viewport size × pixelRatio` (devicePixelRatio, capped by `getMaxCanvasSize()` in `utils/canvasUtils.ts`).

Two render paths:

| Path | What it does | When |
|---|---|---|
| `renderPageAtCurrentScale()` | Full `page.render()` at current `scale`, then copies the result into an offscreen "HQ canvas" (`highQualityCanvasRef`) and records `baseScale` | First render, rotation change, or `\|scale − baseScale\| > 0.8` while not zooming |
| `updateDisplayCanvas()` | No PDF re-render — resizes canvas backing store and `drawImage`s the HQ bitmap stretched to the new size (blurry upscale) | Scale changed but below threshold, or mid-gesture |

Decision point: `ViewPage.tsx` effect on `[scale, ...]` (~lines 423–483).

```ts
const SCALE_THRESHOLD = 0.8; // absolute scale units
...
!highQualityCanvasRef.current ||
hqIsEmpty ||
(scaleDifference > SCALE_THRESHOLD && !isPinchZooming && !isWheelZooming) ||
rotationChanged ||
(isCurrentPage && !hasRendered)
```

The whole effect is gated by `shouldRenderNow = inView || selected || adjacent(±1)` — **off-screen pages update neither their bitmap nor their CSS size.**

### 1.2 Wheel zoom (`useZoomToMouse.ts`)

- Global `wheel` listeners on `document` **and** `window` (capture phase). Calls `preventDefault` on every matching wheel event anywhere in the app (Ctrl+wheel when `zoomWithCtrl`, every wheel otherwise).
- During a gesture:
  - Dispatches `setIsWheelZooming(true)` → suppresses HQ re-renders in `ViewPage`.
  - Applies `transform: scale(N)` + `transform-origin` (first event's mouse %) **to only the single page element under the cursor** (`[data-page-number]`).
  - Fixed `±0.1` cumulative multiplier per wheel event — `deltaY` magnitude is ignored.
- Finalize: after `ZOOM_FINALIZE_DELAY_MS = 500`ms of wheel silence:
  1. `dispatch(setScale(baseScale × cumulative))`
  2. Nested double `requestAnimationFrame`
  3. Remove CSS transform
  4. `getBoundingClientRect()` on the page, compute delta between anchored point and mouse position
  5. Adjust `container.scrollLeft/scrollTop`

### 1.3 Pinch zoom (`useZoomToPinch.ts`)

Near-identical copy of the wheel logic via `@use-gesture/react` `usePinch`: single-page CSS transform, `isPinchZooming` flag, same 500ms debounced finalize with double-rAF scroll compensation.

### 1.4 Other scale writers

| Source | Behavior |
|---|---|
| `ViewerMenu` zoom in/out buttons | `dispatch(setScale ± 0.25)` — **no scroll anchoring** |
| Keyboard Ctrl +/-/0 (inside `useZoomToMouse`) | `setScale` + double-rAF center anchoring; `0` hard-resets to 1.5 |
| `ZoomAreaLayer` | `setScale(newScale)` — no anchoring |
| `handleScaleChange` (returned by `useZoomToMouse`) | Scroll-anchoring helper — **never consumed in `Viewer.tsx`, dead code** |

### 1.5 Root causes of the jumps / non-smoothness

1. **Single-page transform.** Only the page under the cursor scales during the gesture; siblings and gaps don't. On finalize the entire document relayouts at once, while scroll compensation accounts only for the anchor page.
2. **Stale layout for off-screen pages.** `shouldRenderNow` gating means non-visible pages keep old CSS sizes → `scrollHeight` changes non-uniformly → anchor math is wrong and pages "pop" when scrolled into view.
3. **Race between finalize and canvas resize.** The double-rAF reads `getBoundingClientRect` expecting React to have committed new canvas sizes, but canvas CSS size is set inside a `useEffect` (post-paint). The `expectedWidth/heightChanged` fallback acknowledges the race but still uses the stale rect's `left/top` → wrong delta → visible jump.
4. **`canvas.width = …` clears the canvas** → blank flash between stretch and re-render.
5. **Absolute `SCALE_THRESHOLD = 0.8`.** Zoom 1.5→2.2 (Δ = 0.7) never re-renders → permanent blur. At high scales the same absolute delta is relatively tiny → re-renders too eagerly. Should be ratio-based.
6. **Steppy zoom.** Fixed ±0.1 per event regardless of `deltaY` magnitude (bad on trackpads), plus a 50ms CSS transition lagging each tick. Transform-origin is fixed at the first event's position but finalize anchors at the last mouse position — inconsistent anchor if the mouse moves mid-gesture.
7. **Duplicate `isCentered` observers** with conflicting criteria write the same state; `checkIfPageContainsViewportCenter` uses `window.scrollY` although scrolling happens inside `pdfContainer`.
8. **Render-cancel race:** `isRenderingRef` is reset in `finally` of a cancelled task, which can clear the flag while a newer render is in flight → possible concurrent `page.render()` calls on the same canvas.

---

## Part 2 — Refactoring Plan

**Core idea:** decouple *layout size* from *backing-store resolution*. Page CSS dims become a pure function of `scale` applied synchronously at React commit; the expensive `page.render()` is debounced/async. This is the standard pdf.js-viewer approach and eliminates the whole class of jump bugs.

### Step 1 — `ViewPage`: layout from render, bitmap async

- Remove all imperative `canvas.style.width/height` writes from `renderPageAtCurrentScale` and `updateDisplayCanvas`.
- Compute `viewport = page.getViewport({scale, rotation})` during render; set `canvasWrapper`/`canvas` size via inline `style` → layout updates atomically for **all** pages in the same commit, visible or not.
- Delete `updateDisplayCanvas()` and the HQ backup canvas (`highQualityCanvasRef`, `hqCanvasScaleRef`, `actualPixelRatioRef`, the `getImageData` emptiness check) — CSS scales the existing bitmap identically for free; no `drawImage`, no blank flash, ~2× less canvas memory per page.
- `page.render()` stays gated by visibility (`inView || selected || adjacent`) but only controls the expensive re-render, not layout.
- Replace absolute `SCALE_THRESHOLD` with a **ratio** check: re-render when `scale/baseScale > ~1.3` or `< ~0.77`, or when a zoom gesture settles.

### Step 2 — `useZoomToMouse`: continuous, anchored zoom

- Drop the single-page CSS-transform + 500ms-finalize design.
- On each wheel event: `newScale = clamp(scale × Math.pow(k, −deltaY))` — proportional to `deltaY` → smooth on trackpads. Dispatch `setScale` throttled to `requestAnimationFrame`. Keep `isWheelZooming` to suppress HQ re-renders mid-gesture.
- Anchor math (no DOM measuring): store once per gesture `mouseRelX/Y` (mouse pos − container rect) and `contentX/Y = (scrollLeft + mouseRelX)/scale`. In `useLayoutEffect` on `scale` change: `scrollLeft = contentX·scale − mouseRelX` (same for Y). Exact, no double-rAF, no rect guessing.
- Attach the wheel listener to `pdfContainer`, not `document`/`window` → stops eating Ctrl+wheel app-wide.
- Keyboard zoom reuses the same path with anchor = container center.

### Step 3 — `useZoomToPinch`: same model

- Continuous `setScale` driven by gesture `scale_offset`; anchor = pinch `origin` midpoint.
- Extract shared logic (clamping, anchor bookkeeping, zoom-end settle, dispatch of `isWheelZooming`/`isPinchZooming`) — the two hooks are ~90% duplicated today.

### Step 4 — unify programmatic zoom

- Route `ViewerMenu` zoom buttons and `ZoomAreaLayer` through the same anchor helper (anchor = container center) — this revives the dead `handleScaleChange` intent and removes keyboard/menu zoom jumps.

### Step 5 — `ViewPage` cleanup

- Merge the two `IntersectionObserver`s producing `isCentered`; fix the center check to use `pdfContainer`'s rect instead of `window.scrollY`.
- Replace the `isRenderingRef` boolean with a render-generation token (monotonic counter) → fixes the cancel race.
- Keep `viewport`/`baseViewport` out of React state where only needed imperatively (refs or on-demand `getViewport`); avoid extra re-renders from `setViewport` during render tasks.

### Step 6 — verify compare modes

- `ComparePageDiff` / `ComparePageSideBySide` have their own canvas pipelines — audit whether they do the same CSS-size-in-effect pattern and apply the same fix if so.

### Trade-offs / alternatives considered

| Approach | Pros | Cons |
|---|---|---|
| **A (chosen): continuous `setScale`** | Exact layout at all times; simple mental model; no transform juggling; anchoring is pure math | All `ViewPage`s re-render per wheel tick (cheap: `getViewport` + style; canvas paint stays debounced) |
| B: transform-scale `pdfContentWrapper` during gesture, commit once | Zero React churn during gesture | Scrollbars don't reflect zoomed size until settle; can't scroll into zoomed overflow mid-gesture; more transform bookkeeping |

---

---

## Part 3 — Additional Performance Improvements

Ranked by impact. Independent of the zoom refactor but share the same files.

### High impact

1. **Context value causes tree-wide re-renders.** `ViewerContext.Provider value={{ state, dispatch }}` is a new object every render and every page consumes the whole context — so `setCurrentPage` on scroll, `setIsWheelZooming`, even `drawingMenuPosition` changes re-render **all N pages**. Split the context (e.g. zoom/scale vs drawing state) or pass needed fields as props to memoized `Page`/`ViewPage` components.
2. **PDF document is never destroyed.** `loadingTask`/`pdfRef` are never `.destroy()`ed on unmount or URL change — parsed document + worker memory leak on every document switch (`Viewer.tsx` ~lines 245–339). Call `loadingTask.destroy()` / `pdf.destroy()` in effect cleanup; call `page.cleanup()` after rendering where appropriate.
3. **Canvas memory is never evicted.** Once rendered, each page keeps its backing store (up to viewport × DPR) forever. For large documents: evict canvases for far-away pages (LRU cap on rendered pages) and unmount distant pages to correctly-sized placeholders.
4. **`willReadFrequently: true` on the display canvas** forces a CPU-backed canvas → slower `page.render()`. Only needed when reading pixels back; the display canvas is only drawn to — drop the flag.
5. **No render scheduling.** On zoom settle all visible pages kick off `page.render()` simultaneously. Add a small priority queue (current page > visible > adjacent) with limited concurrency — the pdf.js `PDFRenderingQueue` model — to avoid jank and wasted parallel renders.

### Medium impact

6. **`drawings.filter()` per page per render** in `Page.tsx` — O(pages × drawings) per pass and creates new arrays that break memoization. Pre-group drawings by `pageNumber` once with `useMemo` in `Viewer`.
7. **Per-page `window` scroll listeners that never fire** — scrolling happens inside `pdfContainer`, not `window`; N dead listeners plus a `getBoundingClientRect` layout read per call. Fold into the single container-level observer (shared with the `isCentered` fix in Step 5).
8. **Duplicate wheel listeners on `document` + `window`** — same handler registered twice, only prevented from double-firing by `stopPropagation` order. One container-scoped listener (covered by Step 2).

### Low impact / nice-to-have

9. **`Promise.all(document.getPage(i))` for all pages** on load (`Viewer.tsx` ~line 283) — lazily `getPage` on demand for very large documents.
10. **Idle pre-render** of adjacent pages via `requestIdleCallback` so scrolling shows rendered content instantly.
11. **`canvasMaxAreaInBytes` render option** to cap backing-store area instead of manually shrinking pixelRatio.

---

## Part 4 — Component Splitting

`ViewPage.tsx` (~740 lines) mixes ≥5 independent concerns. Proposed structure:

```
ViewPage/
├── ViewPage.tsx                  # composition only (~150-200 lines)
├── PageLayers.tsx                # drawing/text/zoom-area layers block
├── hooks/
│   ├── usePageCanvasRender.ts    # canvas backing store, render task mgmt,
│   │                             # scale-threshold logic, rotation re-render
│   ├── usePageVisibility.ts      # IntersectionObservers, inView/isCentered,
│   │                             # onBecameVisible, hasRendered
│   └── useDragDetection.ts       # mousedown → drag threshold tracking
└── utils/
    └── drawingHitTest.ts         # normalized-point → drawing lookup
```

| Lines today | Concern | Extracts to |
|---|---|---|
| 67–108 | drag threshold tracking via temp window listeners | `useDragDetection` → returns `isDraggingRef`, `handleMouseDown` |
| 110–159 | click → normalized coords → hit-test drawings | thin `handleDrawingClick`; hit-test loop → `drawingHitTest.ts` (pure, testable) |
| 179–420 | `renderPageAtCurrentScale`, `updateDisplayCanvas`, canvas/task refs | `usePageCanvasRender` → exposes `canvasRef`, `canvasWrapperRef`, `viewport`, `hasRendered` |
| 161–176, 512–627, 594–600 | two observers + center check + became-visible notify | `usePageVisibility` → `{ containerRef, inView, isCentered }` (duplicate observers merged here) |
| 485–510 | rotation-change re-render + re-center | inside `usePageCanvasRender` |
| 692–738 | conditional drawing layers JSX | `PageLayers` component |

Side benefits:

- `usePageCanvasRender` becomes the single owner of the new "CSS size from render, bitmap async" model from Part 2 — the refactor lands in one hook, not the big component.
- `drawingHitTest` is a pure function → unit-testable without rendering.
- Same pattern applies later to `ComparePageDiff`/`ComparePageSideBySide`, which duplicate much of this logic.
- `Viewer.tsx` (~508 lines) can get the same treatment afterwards (doc loading, page overrides, menus) — `ViewPage` first.

---

## Implementation checklist

- [ ] `ViewPage.tsx`: inline-style sizing from `scale`; delete `updateDisplayCanvas`, HQ canvas refs, `getImageData` check
- [ ] `ViewPage.tsx`: ratio-based re-render threshold + settle trigger; keep visibility gating for `page.render()` only
- [ ] `ViewPage.tsx`: merge `isCentered` observers; fix center check to use container rect
- [ ] `ViewPage.tsx`: render-generation token replacing `isRenderingRef`
- [ ] `useZoomToMouse.ts`: continuous proportional zoom, container-scoped listener, rAF throttle, `useLayoutEffect` anchor restore
- [ ] `useZoomToPinch.ts`: same continuous model; extract shared helpers
- [ ] `ViewerMenu` / `ZoomAreaLayer` / keyboard: route through shared anchor path
- [ ] Audit `ComparePageDiff` / `ComparePageSideBySide` canvas sizing
- [ ] Split/memoize `ViewerContext` value; memoize `Page`/`ViewPage`
- [ ] Destroy `loadingTask`/`pdfRef` in effect cleanup; `page.cleanup()` where appropriate
- [ ] Canvas eviction (LRU) + placeholder unmount for distant pages
- [ ] Drop `willReadFrequently` from display canvas
- [ ] Render priority queue (current > visible > adjacent) with concurrency cap
- [ ] `useMemo` grouping of `drawings` by `pageNumber` in `Viewer`
- [ ] Lazy `getPage` for large documents; `requestIdleCallback` pre-render of adjacent pages
- [ ] Split `ViewPage.tsx` → `usePageCanvasRender` / `usePageVisibility` / `useDragDetection` / `drawingHitTest` / `PageLayers` (Part 4)
- [ ] Manual QA: wheel & trackpad zoom at page corners/edges, toolbar zoom, pinch on mobile, rotation while zoomed, page navigation during zoom, memory profile (backup canvas removal + document destroy)
