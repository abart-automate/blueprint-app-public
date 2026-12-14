# Future improvements

Known issues and planned work that is not scheduled yet. Each entry says what
the user sees, why it happens, and the proposed fix.

## Photo viewer: full-size photos take 3–5 s to sharpen on iPhone

**What the user sees.** A photo opened in the viewer (`js/lightbox.ts`) shows
its blurry thumbnail for 3–5 seconds before the sharp image appears. It never
goes black: the thumbnail is shown on every slide until the full image is
decoded.

**Why.** The viewer always loads the stored original, which can be up to
`MAX_STORED_PIXELS` (16 MP, `js/media.ts`). On a phone, loading that blob and
decoding it at full resolution takes seconds. The viewer also preloads one
neighbour on each side (`preload: [1, 1]`), so up to three originals decode at
once. The full resolution is only needed when the user zooms in.

**Proposed fix: a screen-sized display copy.**
- When a photo is added, `processMediaFile()` also renders a display copy
  (about 2048–2560 px on the long edge, JPEG), the same way it renders `thumb`.
- Store it on the media row next to `thumb`. Every place that handles `thumb`
  must handle it too: `saveNewMedia`, `loadMedia`, the byte fallback in
  `storeMediaRow` (`thumbBytes`), export/import, and `deriveMetadata`.
- In the viewer, pass both images as a `srcset` with width descriptors.
  PhotoSwipe updates `sizes` as the zoom changes, so the browser shows the
  display copy at fit and switches to the original only when zoomed in.
- Backfill existing photos once, one at a time (each needs a full decode),
  and fall back to the original while a photo has no display copy.

**Cost.** About 300–500 KB more storage per photo, plus a data migration.

**To check it works.** Extend the photo viewer tests in
`e2e/ui-interactions.spec.ts` to check that the display copy loads at fit and
the original loads after zooming. Then time it on a real iPhone, because
emulation does not reproduce phone decode speed.
