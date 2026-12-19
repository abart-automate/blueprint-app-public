import { FORM_TYPE } from './entity-config.js';
import { state } from './state.js';
/* ============================================================
   VIEW STATE
   What the user has arranged on screen that a re-render must not
   throw away: which detail sections are open, and (see below)
   scroll position, list search/filter and the focused field.
   DOM-only helpers; no data loading.
   Depends on: entity-config.js (FORM_TYPE), state.js (state)
   ============================================================ */

/* ---- Expanded detail sections ---- */

/**
 * Open/closed choices the user made, per record, by section key. A record's
 * sections start in their default state; once the user toggles one, that
 * choice wins on every later render of the record (an autosave, a child
 * added from the panel, a network-type change, coming back via Back) until
 * the page is reloaded. Bounded so a long session can't grow it forever.
 */
const _expanded = new Map<string, Map<string, boolean>>();
const MAX_REMEMBERED_RECORDS = 100;

/** The key the open detail record's section choices are stored under. */
export function detailRecordKey(): string {
  const { detailType, detailId, detailSlotNumber } = state;
  return detailType === FORM_TYPE.PLC_SLOT
    ? `${detailType}:${detailId}:${detailSlotNumber}`
    : `${detailType}:${detailId}`;
}

/** Whether section `key` of the open record renders expanded (`dflt` if the user never toggled it). */
export function isSectionExpanded(key: string, dflt: boolean): boolean {
  return _expanded.get(detailRecordKey())?.get(key) ?? dflt;
}

/** Records the user's open/closed choice for section `key` of the open record. */
export function setSectionExpanded(key: string, expanded: boolean, recordKey: string = detailRecordKey()): void {
  let rec = _expanded.get(recordKey);
  if (rec) {
    _expanded.delete(recordKey); // re-insert below: Map order doubles as recency
  } else {
    rec = new Map();
    if (_expanded.size >= MAX_REMEMBERED_RECORDS) _expanded.delete(_expanded.keys().next().value as string);
  }
  rec.set(key, expanded);
  _expanded.set(recordKey, rec);
}

/** Shows or hides one rendered collapsible section and remembers the choice. */
export function setCollapsibleOpen(section: Element, open: boolean): void {
  const btn  = section.querySelector<HTMLElement>('.det-section-toggle');
  const body = section.querySelector<HTMLElement>('.det-section-body');
  if (!btn || !body) return;
  btn.setAttribute('aria-expanded', String(open));
  body.style.display = open ? '' : 'none';
  const key = (section as HTMLElement).dataset.sectionKey;
  if (key) setSectionExpanded(key, open);
}

const _wired = new WeakSet<Element>();

/**
 * One delegated click handler for every collapsible section inside
 * `container` (the detail panel), present and future, so re-renders don't
 * re-wire anything. Safe to call on every render.
 */
export function wireCollapsibles(container: Element): void {
  if (_wired.has(container)) return;
  _wired.add(container);
  container.addEventListener('click', e => {
    const btn = (e.target as Element | null)?.closest('.det-section-toggle');
    const section = btn?.closest('.det-collapsible');
    if (!btn || !section || !container.contains(section)) return;
    e.stopPropagation();
    setCollapsibleOpen(section, btn.getAttribute('aria-expanded') !== 'true');
  });
}

/* ---- Detail panel: scroll and focus ---- */

/** The record the detail panel's DOM currently shows (null once closed). */
let _renderedDetailKey: string | null = null;

export type DetailView = {
  recordKey: string,
  scrollTop: number,
  /** data-edit-field of the focused control, and its caret. */
  focusKey: string | null,
  selStart: number | null,
  selEnd: number | null,
};

const detailScrollEl = (panel: Element) => panel.querySelector<HTMLElement>('.det-panel-scroll');

/**
 * What the user sees in the detail panel right now, or null when the panel
 * shows nothing or a different record than the one about to render.
 */
export function captureDetailView(panel: Element): DetailView | null {
  if (!_renderedDetailKey || _renderedDetailKey !== detailRecordKey()) return null;
  const active = document.activeElement as HTMLInputElement | null;
  const focused = active && panel.contains(active) ? active.dataset?.editField ?? null : null;
  let selStart: number | null = null;
  let selEnd: number | null = null;
  try { selStart = focused ? active!.selectionStart : null; selEnd = focused ? active!.selectionEnd : null; } catch { /* <select> has no caret */ }
  return { recordKey: _renderedDetailKey, scrollTop: detailScrollEl(panel)?.scrollTop ?? 0, focusKey: focused, selStart, selEnd };
}

/** Scroll position of the detail panel as it is now (0 if nothing is shown). */
export function detailScrollTop(panel: Element): number {
  return detailScrollEl(panel)?.scrollTop ?? 0;
}

/** Call after every detail render: the panel now shows the open record. */
export function markDetailRendered(): void {
  _renderedDetailKey = detailRecordKey();
}

/** Call when the detail panel is emptied, so the next open starts at the top. */
export function forgetRenderedDetail(): void {
  _renderedDetailKey = null;
}

/** Puts scroll, focus and caret back after a re-render of the same record. */
export function restoreDetailView(panel: Element, view: DetailView | null, scrollTop: number): void {
  const scrollEl = detailScrollEl(panel);
  if (scrollEl) scrollEl.scrollTop = scrollTop;
  if (!view?.focusKey || view.recordKey !== detailRecordKey()) return;
  const control = panel.querySelector<HTMLInputElement>(`[data-edit-field="${CSS.escape(view.focusKey)}"]`);
  if (!control) return;
  control.focus({ preventScroll: true });
  if (view.selStart !== null && typeof control.setSelectionRange === 'function') {
    try { control.setSelectionRange(view.selStart, view.selEnd ?? view.selStart); } catch { /* not a text control */ }
  }
}

/* ---- List pages: scroll, search, filter chip ---- */

export type ListView = { page: string, scrollTop: number, search: string, chip: string };

/** The page #app-main currently shows (null before the first render). */
let _renderedPage: string | null = null;

/**
 * What the user arranged on the current list page, or null when the page
 * about to render is a different one (a navigation starts fresh).
 */
export function captureListView(main: HTMLElement): ListView | null {
  if (_renderedPage !== state.page) return null;
  return {
    page: state.page,
    scrollTop: main.scrollTop,
    search: main.querySelector<HTMLInputElement>('#list-search')?.value ?? '',
    chip: main.querySelector<HTMLElement>('#filter-chips .chip.active')?.dataset.val ?? 'all',
  };
}

/** Call after every page render: #app-main now shows state.page. */
export function markPageRendered(): void {
  _renderedPage = state.page;
}

/** The next page render starts fresh (a nav tap, even on the current page). */
export function forgetRenderedPage(): void {
  _renderedPage = null;
}

/** Test hook: forget every remembered section choice and rendered view. */
export function _resetViewState(): void {
  _expanded.clear();
  _renderedDetailKey = null;
  _renderedPage = null;
}

/* ---- Showing a new record ---- */

/** Scrolls a card into view and briefly highlights it (a record just created). */
export function flashRecord(card: HTMLElement): void {
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  card.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
  card.classList.remove('card-flash');
  void card.offsetWidth; // restart the animation if it is already running
  card.classList.add('card-flash');
  card.addEventListener('animationend', () => card.classList.remove('card-flash'), { once: true });
}
