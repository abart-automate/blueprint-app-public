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

/** Test hook: forget every remembered section choice. */
export function _resetViewState(): void {
  _expanded.clear();
}
