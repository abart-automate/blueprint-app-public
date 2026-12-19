import type { DbRecord } from './db.js';
import type { AssetChildLookup, EntityConfig, EntityType, FormType, RefFieldDef } from './entity-config.js';
import type { ChecklistItem, ChecklistSubItem, LayoutMode } from './utils.js';

import { getById, getSetting, setSetting, upsert } from './db.js';
import { ASSET_CLASS_NETWORK_PORTS, CARD_TYPE_NET_TYPES, ENTITY, FORM_TYPE, assetUsesNetwork, linksViaNetworkPort, ICON_CHECK, ICON_CHEVRON, ICON_CIRCLE, ICON_NOTE, ICON_PLUS, ICON_RM, ICON_TRASH } from './entity-config.js';
import { $, el, loadCache, refreshAll, showToast, state } from './state.js';
import { buildLegacyNetworkPortRow, calcAreaCompleteness, calcChecklistAutoItems, calcCompleteness, calcPanelDevicesCompleteness, completenessColor, entityIcon, esc, formatNetworkPortLabels, formatRelativeTime, getEntityNetworkPorts, getLayoutMode, resolveRefName, sortByName } from './utils.js';
import { getFirstMedia, isMediaRef, loadMedia, markFormMediaStart, revokeAllMediaUrls, revokeBlobUrlsInContainer, revokeFormMediaUrls, toMediaRefs } from './media.js';
import { renderMediaGallery } from './renderers/tables.js';
import { renderForm } from './renderers/form.js';
import { enqueueDetailWrite, flushOrBlockPendingAutosave, flushPendingAutosave, patchChildSection, renderDetail, resetAutosaveSession, revealChildCard } from './renderers/detail.js';
import { cascadePanelAreaToAssets, clearAllData, deleteItem, importData, showExportOptions } from './operations.js';
import { restorePhotosFromBackup } from './media-restore.js';
import { renderPartsLibraryPage } from './parts-library.js';
import type { ListView } from './view-state.js';
import { captureListView, detailScrollTop, flashRecord, forgetRenderedDetail, forgetRenderedPage, markPageRendered } from './view-state.js';
/* ============================================================
   MAIN PAGE CONTROLLER
   Renders home, checklist, and list pages; manages detail panel
   and form sheet lifecycle.
   Depends on: entity-config, state, utils, renderers/*, operations.
   ============================================================ */

/* Entity configuration, shared field arrays, icon constants, and ASSIGN_STORE_MAP
   are defined in js/entity-config.js (loaded before this file). */

/* State object, DOM refs, showToast, confirm, loadCache, refreshAll
   are defined in js/state.js (loaded before this file). */

/* esc, resolveRef, resolveRefName, getEffectiveFields, itemTables, getIpPrefix,
   calcCompleteness, calcArea/PanelDevicesCompleteness, buildDetailCompletenessHtml,
   entityIcon are defined in js/utils.js. Media processing and object-URL helpers
   live in js/media.js; the fullscreen viewer in js/lightbox.js. */

/* ============================================================
   BACK BUTTON / DETAIL PANEL
   ============================================================ */

/**
 * Resets all detail edit state properties back to their empty defaults, and
 * cancels/clears any in-flight autosave (resetAutosaveSession — see
 * js/renderers/detail.js). Called after a discard or a force-close so
 * nothing lingers to autosave against a panel that's no longer open.
 */
export function _clearDetailEditState(): void {
  state.detailChanges        = {};
  state.detailMediaDirty     = false;
  state.detailImages         = [];
  state.detailNamedPhotos    = {};
  state.detailItemTables     = {};
  state.detailSwitchNetworks = [];
  state.detailSwitchPorts    = [];
  state.detailAssetNetworkPorts = [];
  state.detailSlotIoPoints    = [];
  state.detailSlotPowerBus    = [];
  state.detailSlotNetworkPorts= [];
  resetAutosaveSession();
}

/**
 * Closes the detail panel immediately — no unsaved-changes prompt.
 * Used internally after the user has already confirmed they want to discard,
 * or when there is nothing to discard.
 *
 * Mobile/tablet: animates the panel back off-screen, then hides it.
 * Desktop:       the panel stays visible but is replaced with a placeholder
 *                because the detail pane is a permanent column.
 *
 * Does NOT refresh the list pane — that is the caller's responsibility:
 *   - closeDetail() calls renderPage() after this to show up-to-date card data.
 *   - navigate() skips the extra renderPage() because it calls renderPage() itself.
 */
export function _closeDetailImmediate(): void {
  el.detail.classList.remove('open');

  // Revoke all blob URLs while el.detail DOM is still intact — must precede innerHTML = ''.
  // revokeBlobUrlsInContainer catches untracked child-section URLs (from hydrateMediaThumbs,
  // not in _mediaUrls) that revokeAllMediaUrls cannot reach. Placing both calls here —
  // before the layout branch — ensures desktop (immediate innerHTML = '') and mobile
  // (innerHTML = '' fires 300ms later in setTimeout) both operate on the live DOM.
  revokeBlobUrlsInContainer(el.detail);
  forgetRenderedDetail(); // the next open starts at the top
  // Release all tracked blob URLs now that the detail panel is gone.
  // (Form-specific URLs are handled by revokeFormMediaUrls in closeSheet.)
  revokeAllMediaUrls();

  if (getLayoutMode() !== 'desktop') {
    /* Animate the panel out before hiding it so the slide-out transition
       plays instead of disappearing instantly. */
    el.detail.classList.add('animating');
    setTimeout(() => {
      el.detail.classList.remove('animating');
      el.detail.style.display = 'none';
      el.detail.innerHTML = '';
    }, 300);
  } else {
    /* Desktop: clear content and show the "select an item" empty state. */
    el.detail.innerHTML = '';
    renderDetailPlaceholder();
  }

  state.detailType       = null;
  state.detailId         = null;
  state.detailSlotNumber = null;
  state.detailStack      = [];
  _clearDetailEditState();
  syncHeader();
}

/**
 * Re-applies layout-dependent DOM state when the responsive tier changes
 * (rotation, window resize). Registered with initLayoutDetection() by init();
 * called once at startup with prev = null.
 *
 * The CSS switches the detail panel between a slide-over overlay
 * (mobile/tablet, shown via .open) and a permanent pane (desktop, always
 * display:flex) — this keeps the panel's classes/content and the header in
 * step with whichever mode is now active.
 */
export function applyLayoutTransition(prev: LayoutMode | null, next: LayoutMode): void {
  const hasDetail = !!state.detailType;
  el.detail.classList.remove('animating');
  if (next === 'desktop') {
    el.detail.classList.remove('open');
    el.detail.style.display = 'flex';
    if (!hasDetail) renderDetailPlaceholder();
  } else if (prev === 'desktop' || prev === null) {
    if (hasDetail) {
      // Keep the selected item on screen as an overlay, without replaying the slide-in.
      el.detail.style.display = 'flex';
      el.detail.classList.add('open');
    } else {
      // Drop the desktop "Select an item" placeholder — the overlay is closed.
      el.detail.style.display = 'none';
      el.detail.innerHTML = '';
    }
  }
  syncHeader();
}

/**
 * Renders an empty-state placeholder inside the detail pane when no entity
 * is selected.  Only meaningful on desktop where the pane is always visible.
 * Reuses the existing .empty and .det-panel-scroll CSS classes.
 */
export function renderDetailPlaceholder(): void {
  el.detail.innerHTML = `
    <div class="det-panel-scroll" style="display:flex;align-items:center;justify-content:center;height:100%">
      <div class="empty">
        <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24"
          fill="none" stroke="currentColor" stroke-width="1.5"
          stroke-linecap="round" stroke-linejoin="round">
          <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
        </svg>
        <h3>Select an item</h3>
        <p>Click any item in the list to view its details here.</p>
      </div>
    </div>
  `;
}

/**
 * Wires up the drag-to-resize handle between the list pane and detail pane.
 *
 * On pointerdown the handle captures the pointer and tracks pointermove to
 * compute a new list-pane width.  The list pane is fixed-width; the detail
 * pane grows to fill the remaining space (flex:1), so resizing the list pane
 * indirectly controls how much room the detail pane receives.
 *
 * The width is clamped between --list-pane-min-w and --list-pane-max-w,
 * applied live as a CSS custom property on :root, and persisted to IndexedDB
 * on pointerup so the preference survives page reload.
 *
 * Uses Pointer Events API so the same code handles mouse, touch, and
 * stylus without extra polyfills.
 *
 * On mobile/tablet this function is effectively a no-op because the handle
 * element is display:none and getLayoutMode() guards the pointerdown handler.
 */
export function initDetailResizeHandle(): void {
  const handle = el.resizeHandle;
  if (!handle) return;

  handle.addEventListener('pointerdown', e => {
    /* Guard: only active when the handle is visible (desktop layout). */
    if (getLayoutMode() !== 'desktop') return;

    handle.classList.add('dragging');
    handle.setPointerCapture(e.pointerId);

    /* Capture the starting cursor position and current list-pane width so we
       can compute a delta rather than reading getBoundingClientRect every frame. */
    const startX = e.clientX;
    const rootStyle = getComputedStyle(document.documentElement);
    const startW = parseInt(
      rootStyle.getPropertyValue('--list-pane-w') || rootStyle.getPropertyValue('--list-pane-w-default'),
      10
    ) || 320;

    /* Read floor/ceiling from CSS variables so they stay in sync with style.css. */
    const minW = parseInt(rootStyle.getPropertyValue('--list-pane-min-w'), 10) || 200;
    const maxW = parseInt(rootStyle.getPropertyValue('--list-pane-max-w'), 10) || 480;

    function onMove(ev: PointerEvent) {
      /* Dragging the handle RIGHT widens the list pane; LEFT narrows it. */
      const delta = ev.clientX - startX;
      const newW  = Math.min(maxW, Math.max(minW, startW + delta));
      document.documentElement.style.setProperty('--list-pane-w', newW + 'px');
    }

    function onUp() {
      handle.classList.remove('dragging');
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup',   onUp);

      /* Persist the final list-pane width to IndexedDB so it survives reload. */
      const finalW = parseInt(
        getComputedStyle(document.documentElement).getPropertyValue('--list-pane-w'),
        10
      );
      if (Number.isFinite(finalW)) setSetting('listPaneWidth', finalW);
    }

    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup',   onUp);
  });
}

/**
 * Opens the detail panel for an entity. If a panel is already open, pushes it
 * onto detailStack so the back button can return to it.
 * @param type  - Entity store name (e.g. 'assets', 'panels')
 * @param id    - Entity id
 *
 * Mobile/tablet: animates the overlay panel in from the right (unchanged).
 * Desktop:       the pane is permanently visible; we just update its content.
 */
export async function openDetail(type: EntityType, id: string): Promise<void> {
  const wasOpen = !!(state.detailType && state.detailId);
  if (wasOpen) {
    /* Save the current record's pending edit first (or stop, if it's invalid and
       the user chooses to fix it) — resetting the edit state below used to
       silently cancel an edit made within the autosave debounce. */
    if (!(await flushOrBlockPendingAutosave())) return;
    state.detailStack.push({ type: state.detailType, id: state.detailId, scrollTop: detailScrollTop(el.detail) });
    /* Reset edit state when drilling into a child so the parent's changes
       don't linger and trigger a false unsaved-changes prompt on the way back. */
    _clearDetailEditState();
  }
  state.detailType = type;
  state.detailId   = id;
  renderDetail();

  if (!wasOpen) _slideDetailIn();
  syncHeader();
}

/**
 * Mobile/tablet: slides the overlay detail panel in from the right.
 * Desktop: no-op — the pane is a permanent column and already visible.
 */
function _slideDetailIn(): void {
  if (getLayoutMode() === 'desktop') return;
  el.detail.classList.remove('animating');
  el.detail.style.display = 'flex';
  requestAnimationFrame(() => requestAnimationFrame(() => el.detail.classList.add('open')));
}

/**
 * Closes the detail panel, or pops back to the previous stacked panel.
 * If there are unsaved changes, prompts the user first.
 * Returns early (keeping the panel open) if the user chooses to cancel.
 */
export async function closeDetail(): Promise<void> {
  // Guard: flush a pending (valid) autosave silently, or block on an invalid
  // one via the narrow "Fix it / Discard this edit" dialog — see B3/Risk 2.
  const proceed = await flushOrBlockPendingAutosave();
  if (!proceed) return; // Invalid edit, user chose "Fix it" — stay on the current detail

  if (await _showPreviousDetail()) return;

  _closeDetailImmediate();
  // Re-render the list so any autosaved edits (e.g. % complete changes) are immediately
  // reflected on the cards. Autosave already patched state.cache directly (persistDetailItem),
  // so renderPage() repaints the list without needing a round-trip to IndexedDB first
  // (renderList() does call loadCache(), but from a hot in-memory store).
  await renderPage();
}

/**
 * Shows the record Back returns to, scrolled where the user left it.
 * Resolves false (showing nothing) when the stack is empty.
 */
async function _showPreviousDetail(): Promise<boolean> {
  const prev = state.detailStack.pop();
  if (!prev) return false;
  state.detailType       = prev.type;
  state.detailId         = prev.id;
  state.detailSlotNumber = prev.slotNumber ?? null;
  await renderDetail({ scrollTop: prev.scrollTop });
  syncHeader();
  return true;
}

/**
 * After a delete: if the open detail record (or a record Back would return
 * to) was deleted, step back to the nearest surviving one, or close the
 * panel. A panel showing a record that still exists is left open — deleting
 * a child card from its parent's panel used to close the parent.
 */
export async function leaveDeletedDetail(deleted: Set<string>): Promise<void> {
  state.detailStack = state.detailStack.filter(e => !e.id || !deleted.has(e.id));
  if (!state.detailType || !deleted.has(state.detailId as string)) return;
  if (!(await _showPreviousDetail())) _closeDetailImmediate();
}

/* ============================================================
   SHEET FORM
   ============================================================ */

/**
 * Opens the bottom-sheet form for creating or editing an entity.
 * @param type   - Entity store name
 * @param id   - Entity id to edit; null for new
 * @param preset - Pre-fill values: { field, value } or { copyFrom: item }
 * Async because existing media is loaded from the `media` store before the form renders.
 */
export async function openSheet(type: EntityType, id: string | null = null, preset: Record<string, any> | null = null): Promise<void> {
  const existing = id ? state.refs[type]?.[id] : (preset?.copyFrom || null);
  // Load media first so a quick Save can never write the form's media as empty.
  const formImages = await loadMedia(existing?.images);
  const formNamedPhotos: typeof state.formNamedPhotos = {};
  for (const [slot, value] of Object.entries(existing?.namedPhotos || {})) {
    formNamedPhotos[slot] = await loadMedia(value as any);
  }
  state.formType   = type;
  state.formId     = id;
  state.formPreset = preset;
  state.formImages = formImages;
  state.formNamedPhotos = formNamedPhotos;
  state.formItemTables = {};
  const cfg = ENTITY[type];
  for (const t of [...(cfg.itemTables || []), ...Object.values(cfg.classItemTables || {}).flat()])
    state.formItemTables[t.key] = existing?.[t.key]?.map((r: any) => ({...r})) ?? [];
  state.formSwitchNetworks = existing?.switchNetworks ? existing.switchNetworks.map((r: any) => ({...r})) : [];
  state.formSwitchPorts    = existing?.switchPorts    ? existing.switchPorts.map((r: any) => ({...r}))    : [];
  state.formAssetNetworkPorts = existing?.networkPorts?.length
    ? existing.networkPorts.map((r: any) => ({...r}))
    : (existing?.networkId ? [buildLegacyNetworkPortRow(existing)] : []);
  // A device created from a network page starts with a port on that network
  // instead of the legacy scalar networkId, which the form would save hidden
  // (NET-04). The preset's field is dropped so saveEntityForm doesn't add it back.
  if (!existing && preset && linksViaNetworkPort(type, preset.field)) {
    state.formAssetNetworkPorts = [{ portNumber: 1, networkId: preset.value }];
    state.formPreset = { ...preset, field: undefined, value: undefined };
  }
  state.formIoPoints       = existing?.ioPoints       ? existing.ioPoints.map((r: any) => ({...r}))       : [];
  const isCopy   = !id && !!preset?.copyFrom;
  const subLabel = isCopy
    ? (existing?.assetSubclass || null)
    : (!id ? (preset?.extra?.assetSubclass || existing?.assetSubclass) : existing?.assetSubclass);
  el.formTitle.textContent = isCopy
    ? `Duplicate ${subLabel || ENTITY[type].label}`
    : (id ? 'Edit ' : 'Add ') + (subLabel || ENTITY[type].label);
  // Mark the blob URL pool boundary before the form renders so that
  // revokeFormMediaUrls() in closeSheet() only revokes form-specific URLs.
  markFormMediaStart();
  renderForm();
  el.backdrop.classList.add('open');
  el.sheet.style.display = 'flex';
  requestAnimationFrame(() => {
    requestAnimationFrame(() => el.sheet.classList.add('open'));
  });
}

export function closeSheet(): void {
  el.sheet.classList.remove('open');
  el.backdrop.classList.remove('open');
  el.formSave.textContent = 'Save';
  el.formSave.disabled    = false;
  // Hide once the slide-out animation ends, unless a form opened meanwhile
  // (every open path sets state.formType first, e.g. the picker's "Create New"
  // closing the picker and opening the form) — hiding then blanked the new form.
  setTimeout(() => {
    if (state.formType) return;
    el.sheet.style.display = 'none';
    el.formBody.innerHTML = '';
  }, 300);
  // Only revoke blob URLs created during this form session; detail-panel URLs must stay
  // valid because the detail panel may still be visible with thumbnails referencing them.
  revokeFormMediaUrls();
  state.formType         = null;
  state.formId           = null;
  state.formPreset       = null;
  state.formImages       = [];
  state.formNamedPhotos  = {};
  state.formItemTables  = {};
  state.formSwitchNetworks = [];
  state.formSwitchPorts    = [];
  state.formAssetNetworkPorts = [];
  state.formIoPoints        = [];
  state.formPowerBus        = [];
  state.formSlotNetworkPorts= [];
  state.pickerMeta        = null;
}

export function openSlotForm(rackId: string, slotNumber: number): void {
  const rack     = state.refs.assets?.[rackId];
  const existing = rack?.slots?.find((s: any) => s.slotNumber === slotNumber) || null;
  state.formType     = FORM_TYPE.PLC_SLOT;
  state.formId       = null;
  state.formPreset   = { rackId, slotNumber };
  state.formImages   = [];
  state.formIoPoints = existing?.ioPoints
    ? existing.ioPoints.map((r: any) => ({ label: r.label ?? r.tagName ?? 'Spare', signalType: r.signalType || '', wiringType: r.wiringType || '' }))
    : [];
  state.formPowerBus = existing?.powerBus
    ? existing.powerBus.map((e: any) => ({ type: e.type || 'Power', refId: e.refId || '', wiring: (e.wiring || []).map((w: any) => ({...w})) }))
    : [];
  // Initialize terminal wiring and network port form state from the saved slot.
  // formItemTables is not set by the generic openSheet() path for slot forms, so
  // it must be initialised explicitly here for renderItemTable to hydrate correctly.
  state.formItemTables        = { terminalWiring: existing?.terminalWiring?.map((r: any) => ({...r})) ?? [] };
  state.formSlotNetworkPorts  = existing?.networkPorts?.map((p: any) => ({...p})) ?? [];
  el.formTitle.textContent = existing
    ? `Slot ${slotNumber} — Edit Card`
    : `Slot ${slotNumber} — Add Card`;
  // Mark the blob URL pool boundary before the form renders — same reason as openSheet().
  markFormMediaStart();
  renderForm();
  el.backdrop.classList.add('open');
  el.sheet.style.display = 'flex';
  requestAnimationFrame(() => requestAnimationFrame(() => el.sheet.classList.add('open')));
}

export async function openSlotDetail(rackId: string, slotNumber: number): Promise<void> {
  const wasOpen = !!state.detailType;
  if (wasOpen) {
    // Same as openDetail(): save (or block on) the rack's pending edit first.
    if (!(await flushOrBlockPendingAutosave())) return;
    state.detailStack.push({ type: state.detailType, id: state.detailId, slotNumber: state.detailSlotNumber, scrollTop: detailScrollTop(el.detail) });
    _clearDetailEditState(); // reset all edit state when drilling into a slot
  }
  state.detailType       = FORM_TYPE.PLC_SLOT;
  state.detailId         = rackId;
  state.detailSlotNumber = slotNumber;
  renderDetail();

  if (!wasOpen) _slideDetailIn();
  syncHeader();
}

export async function openAssignOrCreate(childType: EntityType, parentField: string, parentId: string): Promise<void> {
  await refreshAll();
  const cfg        = ENTITY[childType];
  // From a network page, offer the devices that have network ports and aren't
  // on this network yet: assigning one adds a port (savePickerForm). Otherwise
  // offer records whose parent field is present but empty.
  const unassigned = linksViaNetworkPort(childType, parentField)
    ? (state.cache.assets || []).filter(a => ASSET_CLASS_NETWORK_PORTS.has(a.assetClass) && !assetUsesNetwork(a as AssetChildLookup, parentId))
    : (state.cache[childType] || []).filter(i => Object.hasOwn(i, parentField) && !i[parentField]);

  if (!unassigned.length) {
    openSheet(childType, null, { field: parentField, value: parentId });
    return;
  }

  const selected = new Set<string>();
  state.formType   = FORM_TYPE.PICKER;
  state.pickerMeta = { childType, parentField, parentId, selected };
  el.formTitle.textContent = `Add ${cfg.label}`;
  el.formSave.textContent  = 'Assign';
  el.formSave.disabled     = true;

  const infoField = cfg.fields.find(f =>
    f.key !== 'name' && f.key !== parentField && f.key !== 'powerId' &&
    (f.type === 'text' || f.type === 'enum')
  );

  const checkIcon = `<svg class="picker-check-icon" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
  const plusIcon  = ICON_PLUS;

  el.formBody.innerHTML = `
    <div style="margin-bottom:20px">
      <button class="btn btn-outline btn-full" id="picker-create-new">${plusIcon} Create New ${esc(cfg.label)}</button>
    </div>
    <div class="picker-or-label">or select existing to assign</div>
    ${unassigned.map(item => {
      const info = infoField ? item[infoField.key] : '';
      return `<div class="picker-item" data-id="${item.id}">
        <div class="picker-item-body">
          <div class="picker-item-name">${esc(item.name)}</div>
          ${info ? `<div class="picker-item-info">${esc(info)}</div>` : ''}
        </div>
        ${checkIcon}
      </div>`;
    }).join('')}
  `;

  const updateBtn = () => {
    el.formSave.disabled    = selected.size === 0;
    el.formSave.textContent = selected.size > 0 ? `Assign (${selected.size})` : 'Assign';
  };

  (el.formBody.querySelector('#picker-create-new') as HTMLElement).addEventListener('click', () => {
    closeSheet();
    openSheet(childType, null, { field: parentField, value: parentId });
  });

  el.formBody.querySelectorAll('.picker-item').forEach(row0 => {
    const row = row0 as HTMLElement;
    row.addEventListener('click', () => {
      const id = row.dataset.id as string;
      if (selected.has(id)) {
        selected.delete(id);
        row.classList.remove('picker-item-selected');
      } else {
        selected.add(id);
        row.classList.add('picker-item-selected');
      }
      updateBtn();
    });
  });

  el.backdrop.classList.add('open');
  el.sheet.style.display = 'flex';
  requestAnimationFrame(() => requestAnimationFrame(() => el.sheet.classList.add('open')));
}

/* ============================================================
   ROUTER
   ============================================================ */

/**
 * Navigates to a new page tab.  If the detail panel is open with unsaved changes,
 * prompts the user before proceeding.  The guard fires BEFORE clearing detailStack
 * so that cancelling the dialog keeps the stack intact and the panel visible.
 */
export async function navigate(page: string): Promise<void> {
  if (state.detailType) {
    // Guard fires BEFORE clearing detailStack so staying (invalid pending edit,
    // "Fix it") keeps the stack intact. See closeDetail()'s identical guard.
    const proceed = await flushOrBlockPendingAutosave();
    if (!proceed) return; // Abort navigation — stay so the user can fix the field
    state.detailStack = [];
    _closeDetailImmediate();
  }
  if (state.formType) closeSheet();
  state.page = page;
  forgetRenderedPage(); // a nav tap starts the page fresh, even the current one
  window.location.hash = page;
  syncHeader();
  document.querySelectorAll('.nav-btn').forEach(b => {
    const btn = b as HTMLElement;
    btn.classList.toggle('active', btn.dataset.page === page);
  });
  renderPage();
}

function pageTitle(page: string): string {
  if (page === 'home')          return 'blueprint';
  if (page === 'checklist')     return 'Checklist';
  if (page === 'parts-library') return 'Parts Library';
  return (ENTITY as Record<string, EntityConfig>)[page]?.plural || 'blueprint';
}

/**
 * Derives the header (title, Back, Add) from state + layout — the only place
 * that sets them, so every path (open/close/drill-down/navigate/rotate)
 * agrees on one rule set:
 *  - Detail shown as an overlay (mobile/tablet), or a drilled-in child on
 *    desktop → Back visible, Add hidden.
 *  - Otherwise → Add visible, Back hidden.
 *  - Title names the detail only while it covers the list (overlay); on
 *    desktop the list stays visible, so the title stays on the page.
 */
export function syncHeader(): void {
  const overlay  = !!state.detailType && getLayoutMode() !== 'desktop';
  const showBack = overlay || state.detailStack.length > 0;
  el.backBtn.style.visibility = showBack ? 'visible' : 'hidden';
  el.addBtn.style.visibility  = showBack ? 'hidden'  : 'visible';
  el.pageTitle.textContent = !overlay ? pageTitle(state.page)
    : state.detailType === FORM_TYPE.PLC_SLOT ? `Slot ${state.detailSlotNumber}`
    : ENTITY[state.detailType as EntityType].label;
}

/* ============================================================
   RECENT CHANGES (detail-panel autosave undo history — B4)
   The toggle button + dropdown panel live in el.header, independent of
   state.page/state.detailStack (Risk 8) — unlike backBtn/addBtn above,
   nothing here is touched by syncHeader().
   ============================================================ */

/** Mirrors the open/close pattern already used for #home-stats-toggle (_statsExpanded). */
export let _historyExpanded = false;

/** Updates the small entry-count badge on the header toggle icon (Risk 1's mitigation). */
export function renderHistoryBadge(): void {
  const count = state.editHistory.length;
  el.historyBadge.hidden = count === 0;
  el.historyBadge.textContent = String(count);
}

/** (Re)builds the Recent Changes dropdown's entry list — newest first, each with its own Undo button. */
export function renderHistoryPanelList(): void {
  const entries = state.editHistory;
  if (!entries.length) {
    el.historyList.innerHTML = `<div class="history-empty">No recent changes</div>`;
    return;
  }
  // data-idx refers to the entry's position in state.editHistory (build strings in
  // original order, THEN reverse — so idx still addresses the right array slot).
  el.historyList.innerHTML = entries.map((entry, idx) => `
    <div class="history-entry" data-idx="${idx}">
      <div class="history-entry-top">
        <span class="history-entry-label">${esc(entry.label)}</span>
        <span class="history-entry-time">${esc(formatRelativeTime(entry.ts))}</span>
      </div>
      <button class="btn btn-outline btn-sm history-entry-undo" data-idx="${idx}">Undo</button>
    </div>
  `).reverse().join('');

  el.historyList.querySelectorAll('.history-entry-undo').forEach(btn0 => {
    const btn = btn0 as HTMLElement;
    btn.addEventListener('click', () => { void undoHistoryEntry(Number(btn.dataset.idx)); });
  });
}

/** Updates both the badge and (if currently open) the panel list — call after any editHistory change. */
export function refreshHistoryUi(): void {
  renderHistoryBadge();
  if (_historyExpanded) renderHistoryPanelList();
}

/** Opens or closes the Recent Changes dropdown. */
export function setHistoryPanelOpen(open: boolean): void {
  if (open === _historyExpanded) return;
  _historyExpanded = open;
  el.historyPanel.hidden = !open;
  el.historyToggle.setAttribute('aria-expanded', String(open));
  if (open) renderHistoryPanelList();
}

/** Click handler for #history-toggle (wired in js/events.js), mirroring home-stats-toggle's pattern. */
export function toggleHistoryPanel(): void {
  setHistoryPanelOpen(!_historyExpanded);
}

/**
 * Closes the dropdown on a tap/click anywhere outside it (or its toggle) and on
 * Escape, like any other popover. The tap still reaches what was tapped, so one
 * tap on a nav button both closes the panel and navigates. Wired once from js/events.js.
 */
export function wireHistoryPanelDismiss(): void {
  document.addEventListener('pointerdown', e => {
    if (!_historyExpanded) return;
    const t = e.target as Node | null;
    if (t && (el.historyPanel.contains(t) || el.historyToggle.contains(t))) return;
    setHistoryPanelOpen(false);
  }, true);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && _historyExpanded) { setHistoryPanelOpen(false); el.historyToggle.focus(); }
  });
}

/** Loads the persisted undo history from settings at app init (js/init.js). */
export async function loadEditHistory(): Promise<void> {
  state.editHistory = (await getSetting('editHistory')) || [];
  renderHistoryBadge();
}

/**
 * Undoes one entry: restores just its one field onto the CURRENT stored
 * record (a single-key merge, not a whole-record replace — preserves
 * id/createdAt/images/namedPhotos, and doesn't touch any OTHER field edited
 * on this record since the entry was captured, since each entry only ever
 * claims one field). Removes the entry, and re-renders.
 */
export async function undoHistoryEntry(idx: number): Promise<void> {
  const entry = state.editHistory[idx];
  if (!entry) return;

  // Save any pending detail-panel edit first, so the re-render below can't
  // drop it and a pending edit to this same field can't overwrite the undo.
  const flushed = await flushPendingAutosave();
  if (!flushed.ok) { showToast('Fix the highlighted field first', 'error'); return; }

  // Returns false when the record (or PLC card) the entry belongs to is gone.
  const applied = await enqueueDetailWrite(async (): Promise<boolean> => {
    if (entry.type === FORM_TYPE.PLC_SLOT) {
      const rack = await getById('assets', entry.id);
      if (!rack) return false;
      const slots = [...(rack.slots || [])];
      // Find the card by its stable uid — its slotNumber may have changed since
      // (reorder/delete). slotNumber is only a fallback for pre-uid entries.
      const sIdx = entry.slotUid
        ? slots.findIndex((s: any) => s.uid === entry.slotUid)
        : slots.findIndex((s: any) => s.slotNumber === entry.slotNumber);
      if (sIdx === -1) return false;
      slots[sIdx] = { ...slots[sIdx], [entry.field]: entry.prevValue };
      await upsert('assets', { ...rack, slots });
      return true;
    }
    const current = await getById(entry.type as EntityType, entry.id);
    if (!current) return false;
    await upsert(entry.type as EntityType, { ...current, [entry.field]: entry.prevValue });
    // Same rule as every other panel-area change: its assets follow it.
    if (entry.type === 'panels' && entry.field === 'areaId') {
      await cascadePanelAreaToAssets(entry.id, entry.prevValue);
    }
    return true;
  });

  await refreshAll();
  // By identity, not idx: the flush above may have added an entry and, with
  // the history full, dropped the oldest, which shifts every index.
  const at = state.editHistory.indexOf(entry);
  if (at !== -1) state.editHistory.splice(at, 1);
  await setSetting('editHistory', state.editHistory);
  refreshHistoryUi();
  if (!applied) {
    showToast('That record no longer exists — removed from history', 'error');
    return;
  }
  await refreshViews();
  showToast('Change undone', 'success');
}

/* ============================================================
   PAGE RENDERING
   ============================================================ */

/** Page renderers; list pages take the view to restore (search, filter chip, scroll). */
export const PAGE_RENDERERS: Record<string, (view: ListView | null) => Promise<void>> = {
  home:           () => renderHome(),
  areas:          view => renderAreasList(view),
  checklist:      () => renderChecklist(),
  'parts-library': () => renderPartsLibraryPage(),
};

let _renderSeq = 0;
let _renderTail: Promise<void> = Promise.resolve();

/**
 * Re-renders the current page based on state.page. Renders run one at a time
 * and only the latest request is carried out: page renderers are async (they
 * load data first), so two overlapping renders — a nav tap while the previous
 * page, or the start page, is still rendering — used to finish in either
 * order, leaving the older page on screen under the newer page's title.
 */
export function renderPage(): Promise<void> {
  const seq = ++_renderSeq;
  const run = _renderTail.then(async () => {
    if (seq !== _renderSeq) return; // superseded by a newer request
    // Refreshing the page already shown keeps the user's place (search,
    // filter chip, scroll) and leaves the old content up until the new is
    // ready. A different page starts fresh behind a spinner, so the old page
    // never shows under the new page's title.
    const view = captureListView(el.main);
    const outgoing = [...el.main.childNodes];
    _activeList?.dispose(); // a list page sets a new one as it renders
    _activeList = null;
    if (!view) {
      el.main.innerHTML = '<div class="spinner"></div>';
      el.main.scrollTop = 0;
    }
    const renderer = PAGE_RENDERERS[state.page]
      || ((v: ListView | null) => renderList(state.page as EntityType, { view: v }));
    await renderer(view);
    // Revoke the outgoing page's blob URLs (hydrateMediaThumbs() creates untracked
    // ones invisible to revokeAllMediaUrls()) now that it is off screen; otherwise
    // they accumulate toward the per-page blob URL cap.
    const gone = document.createElement('div');
    for (const node of outgoing) if (!node.isConnected) gone.appendChild(node);
    revokeBlobUrlsInContainer(gone);
    if (view) el.main.scrollTop = view.scrollTop;
    markPageRendered();
  });
  _renderTail = run.catch(err => console.error('[renderPage]', err));
  return run;
}

/** Scrolls to and flashes a record's card on the current page (list controller first, then any card, e.g. Areas). */
function _revealRecord(id: string): boolean {
  if (_activeList?.reveal(id)) return true;
  const card = el.main.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]:is(.card, .area-card)`);
  if (!card) return false;
  flashRecord(card);
  return true;
}

/** A record that was just created or edited. */
export type RecordChange = { type: EntityType, id: string };

let _refreshTail: Promise<unknown> = Promise.resolve();

/**
 * The one way to bring the screen up to date after data changed. Reloads
 * what changed into the cache, then updates as little of the screen as
 * shows the change. Given the one record that changed:
 *  - a list of its type on screen updates just that record's card
 *    (renderList's controller);
 *  - an open detail record with a child section of its type updates just
 *    that section (patchChildSection) — the rest of the panel, and any edit
 *    in progress there, is left alone.
 * Anything else — bulk changes, deletes (which can cascade and unlink other
 * records), a change to another type (which can move counts between cards),
 * or a change to the open record itself — re-renders the page and/or panel
 * in place, keeping scroll, search, filter, open sections and focus.
 * With `reveal`, scrolls the changed record's card into view and flashes it
 * (in the panel's child section, else on the page). Resolves true if it did.
 * Calls run one at a time, in order.
 */
export function refreshViews(change?: RecordChange, { reveal = false }: { reveal?: boolean } = {}): Promise<boolean> {
  const run = _refreshTail.then(async () => {
    await refreshAll();
    await _renderTail; // never patch a list that a pending page render is about to replace
    const record = change && state.refs[change.type]?.[change.id];
    if (record && _activeList?.type === change.type) _activeList.upsert(record);
    else await renderPage();
    if (state.detailType) {
      const patched = !!record && change.id !== state.detailId && patchChildSection(change.type);
      if (!patched) await renderDetail();
    }
    if (!reveal || !change) return false;
    // The panel first: on mobile it covers the page, and on desktop it is where
    // the user just tapped "+ Add".
    return (!!state.detailType && revealChildCard(change.type, change.id)) || _revealRecord(change.id);
  });
  _refreshTail = run.catch(err => console.error('[refreshViews]', err));
  return run;
}

/* ---- HOME ---- */

export let _swBuildCache: string | null = null;

/**
 * Reads the running SW_BUILD stamp straight out of Cache Storage — shared
 * between the page and the service worker, so no message round-trip to the
 * worker is needed. Resolves to null if the Cache Storage API is unavailable
 * or nothing's been precached yet. Cached after the first lookup since the
 * controlling build can't change without a reload.
 */
export async function getRunningBuild(): Promise<string | null> {
  if (_swBuildCache) return _swBuildCache;
  if (!('caches' in window)) return null;
  const keys = (await caches.keys()).filter(k => k.startsWith('plant-asset-'));
  if (keys.length === 0) return null;
  // SW_BUILD's timestamp-first format makes lexicographic sort == chronological
  // order. While an update sits unconsumed in the service worker's `waiting`
  // state, both the old (active) and new (precached) caches can briefly
  // coexist — the OLDEST entry is always the one actually controlling the
  // page, so that's what the footer/export metadata must report.
  keys.sort();
  _swBuildCache = keys[0].slice('plant-asset-'.length);
  return _swBuildCache;
}

/**
 * Renders "20260909T2141Z-0ea8a43" as "2026-09-09 21:41 UTC (0ea8a43)" for display.
 */
export function formatBuildLabel(build: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})Z-(.+)$/.exec(build);
  if (!m) return build;
  const [, y, mo, d, h, mi, hash] = m;
  return `${y}-${mo}-${d} ${h}:${mi} UTC (${hash})`;
}

/** Renders the plant home page with summary stats, area cards, and checklist overview. */
export async function renderHome(): Promise<void> {
  await refreshAll();
  const [plantName, plantDesc] = await Promise.all([
    getSetting('plantName').then(v => v || 'My Plant'),
    getSetting('plantDesc').then(v => v || 'Tap the edit button to set plant info'),
  ]);

  const counts: Record<string, number> = {};
  for (const key of Object.keys(ENTITY)) counts[key] = state.cache[key as EntityType]?.length ?? 0;

  const isStandalone = window.matchMedia('(display-mode: standalone)').matches;
  const showInstall = !isStandalone && !!state.deferredInstallPrompt;
  const runningBuild = await getRunningBuild();

  el.main.innerHTML = `
    <div class="home-hero">
      <div class="home-plant-name">${esc(plantName)}</div>
      <div class="home-plant-desc">${esc(plantDesc)}</div>
      <button class="home-edit-btn" id="home-edit-plant" aria-label="Edit plant info">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
      </button>
      <button class="home-stats-toggle${_statsExpanded ? ' expanded' : ''}" id="home-stats-toggle" aria-label="Toggle summary" aria-expanded="${_statsExpanded}">Summary ${ICON_CHEVRON}</button>
    </div>
    <div class="stats-grid" id="home-stats-grid"${_statsExpanded ? '' : ' hidden'}>
      ${Object.entries(ENTITY).map(([key, cfg]) => `
        <div class="stat-card" data-nav="${key}">
          <div class="stat-icon" style="background:${cfg.bgColor};color:${cfg.color}">${entityIcon(key, 22)}</div>
          <div class="stat-info">
            <div class="stat-count">${counts[key]}</div>
            <div class="stat-label">${cfg.plural}</div>
          </div>
        </div>
      `).join('')}
    </div>
    ${showInstall ? `
    <div class="home-install-card">
      <div class="home-install-icon">
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24"
          fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
          stroke-linejoin="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
          <polyline points="7 10 12 15 17 10"/>
          <line x1="12" y1="15" x2="12" y2="3"/>
        </svg>
      </div>
      <div class="home-install-body">
        <div class="home-install-title">Install blueprint</div>
        <div class="home-install-desc">Add to your home screen for offline use</div>
      </div>
      <button class="btn btn-primary home-install-btn" id="home-install-btn">Install</button>
    </div>
    ` : ''}
    <div class="home-data-actions">
      <div class="section-label">Tools</div>
      <div class="home-data-btns">
        <button class="btn btn-outline" id="home-parts-lib-btn">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
          Parts Library
        </button>
      </div>
    </div>
    <div class="home-data-actions">
      <div class="section-label">Data Management</div>
      <div class="home-data-btns">
        <button class="btn btn-outline" id="home-export-btn">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          Export
        </button>
        <button class="btn btn-outline" id="home-import-btn">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
          Import
        </button>
        <button class="btn btn-danger" id="home-clear-btn">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
          Clear All Data
        </button>
        <button class="btn btn-outline home-data-btn-full" id="home-restore-photos-btn" title="Replace unavailable photos with the copies in a JSON export">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
          Restore Photos from Backup
        </button>
      </div>
    </div>
    <div class="home-footer">
      <span class="home-version">${runningBuild ? formatBuildLabel(runningBuild) : ''}</span>
    </div>
  `;

  el.main.querySelector('#home-edit-plant')?.addEventListener('click', () => openPlantForm());
  el.main.querySelector('#home-stats-toggle')?.addEventListener('click', () => {
    _statsExpanded = !_statsExpanded;
    const grid = el.main.querySelector('#home-stats-grid') as HTMLElement;
    const btn  = el.main.querySelector('#home-stats-toggle') as HTMLElement;
    grid.hidden = !_statsExpanded;
    btn.classList.toggle('expanded', _statsExpanded);
    btn.setAttribute('aria-expanded', String(_statsExpanded));
  });
  el.main.querySelectorAll('.stat-card').forEach(card0 => {
    const card = card0 as HTMLElement;
    card.addEventListener('click', () => navigate(card.dataset.nav as string));
  });
  el.main.querySelector('#home-parts-lib-btn')?.addEventListener('click', () => navigate('parts-library'));
  el.main.querySelector('#home-export-btn')?.addEventListener('click', showExportOptions);
  el.main.querySelector('#home-import-btn')?.addEventListener('click', importData);
  el.main.querySelector('#home-clear-btn')?.addEventListener('click', clearAllData);
  el.main.querySelector('#home-restore-photos-btn')?.addEventListener('click', () => void restorePhotosFromBackup());
  if (showInstall) {
    el.main.querySelector('#home-install-btn')?.addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      const { outcome } = await state.deferredInstallPrompt.userChoice;
      if (outcome === 'accepted') {
        state.deferredInstallPrompt = null;
        renderHome();
      }
    });
  }
}

/* ---- CHECKLIST PAGE ---- */
export async function renderChecklist(): Promise<void> {
  await refreshAll();
  const items = (await getSetting('checklistItems')) || [];
  // Reuse home-checklist container ID — only one page renders at a time
  el.main.innerHTML = `<div class="home-checklist" id="home-checklist">
    ${buildChecklistHtml(calcChecklistAutoItems(), items)}
  </div>`;
  await bindChecklistEvents(items);
}

export let _statsExpanded = false;
export const _expandedAutoKeys = new Set<string>();

export function buildChecklistHtml(autoItems: ChecklistItem[], customItems: any[]): string {
  const autoDone  = autoItems.reduce((s, i) => s + i.done, 0);
  const autoTotal = autoItems.reduce((s, i) => s + i.total, 0);
  const custDone  = customItems.filter(i => i.completed).length;
  const custTotal = customItems.length;
  const grandDone  = autoDone + custDone;
  const grandTotal = autoTotal + custTotal;
  const pct        = grandTotal > 0 ? Math.round(grandDone / grandTotal * 100) : 0;
  const allDone    = grandTotal > 0 && grandDone === grandTotal;

  const autoRows = autoItems.map(item => {
    const complete  = item.done === item.total;
    const hasSubs   = !!item.subItems?.length;
    const expanded  = _expandedAutoKeys.has(item.key);

    const row = `<div class="checklist-item checklist-item-auto${complete ? ' checklist-done' : ''}">
      <span class="checklist-check-icon${complete ? ' checklist-icon-complete' : ''}">${complete ? ICON_CHECK : ICON_CIRCLE}</span>
      <span class="checklist-label">${esc(item.label)}</span>
      <span class="checklist-count">${item.done}/${item.total}</span>
      ${hasSubs ? `<button class="checklist-expand-btn${expanded ? ' expanded' : ''}" data-key="${esc(item.key)}" aria-label="Toggle subtypes">${ICON_CHEVRON}</button>` : ''}
    </div>`;

    if (!hasSubs) return row;

    const subRows = (item.subItems as ChecklistSubItem[]).map(sub => {
      const sc = sub.done === sub.total;
      return `<div class="checklist-item checklist-subitem checklist-item-auto${sc ? ' checklist-done' : ''}">
        <span class="checklist-check-icon${sc ? ' checklist-icon-complete' : ''}">${sc ? ICON_CHECK : ICON_CIRCLE}</span>
        <span class="checklist-label">${esc(sub.label)}</span>
        <span class="checklist-count">${sub.done}/${sub.total}</span>
      </div>`;
    }).join('');

    return `${row}<div class="checklist-subgroup" data-parent="${esc(item.key)}"${expanded ? '' : ' hidden'}>${subRows}</div>`;
  }).join('');

  const customRows = customItems.map(item => {
    // Show the note icon in accent color when the item already has notes or attached media
    const hasDetail = !!(item.notes || item.images?.length);
    return `
    <div class="checklist-item${item.completed ? ' checklist-done' : ''}">
      <button class="checklist-toggle-btn" data-cid="${esc(item.id)}" aria-label="Toggle task">
        <span class="${item.completed ? 'checklist-icon-complete' : ''}">${item.completed ? ICON_CHECK : ICON_CIRCLE}</span>
      </button>
      <span class="checklist-label">${esc(item.label)}</span>
      <button class="checklist-detail-btn${hasDetail ? ' has-detail' : ''}" data-cid="${esc(item.id)}" aria-label="Notes and photos">${ICON_NOTE}</button>
      <button class="checklist-delete-btn" data-cid="${esc(item.id)}" aria-label="Delete task">${ICON_RM}</button>
    </div>
    <div class="checklist-item-details" id="checklist-detail-${esc(item.id)}" hidden>
      <textarea class="checklist-notes-input f-textarea" data-cid="${esc(item.id)}" placeholder="Add notes…" rows="3">${esc(item.notes || '')}</textarea>
      <div class="checklist-media-wrap" id="checklist-media-${esc(item.id)}"></div>
    </div>`;
  }).join('');

  return `
    <div class="section-label">Discovery Checklist</div>
    <div class="checklist-summary${allDone ? ' checklist-summary-complete' : ''}">
      <div class="checklist-summary-top">
        <span class="checklist-summary-label">All Items</span>
        <span class="checklist-summary-meta">${grandDone}/${grandTotal} &bull; ${pct}%</span>
      </div>
      <div class="checklist-summary-track"><div class="checklist-summary-fill" style="width:${pct}%"></div></div>
    </div>
    ${autoItems.length ? `<div class="checklist-group">${autoRows}</div>` : ''}
    <div class="checklist-group checklist-custom">
      ${customRows}
      <div class="checklist-add-row">
        <input id="checklist-new-input" class="f-input checklist-new-input" type="text" placeholder="Add task…" maxlength="120">
        <button class="btn btn-outline checklist-add-btn" id="checklist-add-btn">${ICON_PLUS}</button>
      </div>
    </div>`;
}

export async function bindChecklistEvents(customItems?: any[]): Promise<void> {
  const container = $('home-checklist');
  if (!container) return;

  // Re-renders the full checklist and re-binds all events (called after toggle/delete/add).
  const rerender = async () => {
    const items = (await getSetting('checklistItems')) || [];
    container.innerHTML = buildChecklistHtml(calcChecklistAutoItems(), items);
    await bindChecklistEvents(items);
  };

  // Expand/collapse auto-item subtypes
  container.querySelectorAll('.checklist-expand-btn').forEach(btn0 => {
    const btn = btn0 as HTMLElement;
    btn.addEventListener('click', () => {
      const key = btn.dataset.key as string;
      const sub = container.querySelector(`.checklist-subgroup[data-parent="${key}"]`) as HTMLElement | null;
      if (!sub) return;
      const nowExpanded = !_expandedAutoKeys.has(key);
      nowExpanded ? _expandedAutoKeys.add(key) : _expandedAutoKeys.delete(key);
      sub.hidden = !nowExpanded;
      btn.classList.toggle('expanded', nowExpanded);
    });
  });

  // Toggle completed state
  container.querySelectorAll('.checklist-toggle-btn').forEach(btn0 => {
    const btn = btn0 as HTMLElement;
    btn.addEventListener('click', async () => {
      const items = (await getSetting('checklistItems')) || [];
      const idx = items.findIndex((i: any) => i.id === btn.dataset.cid);
      if (idx === -1) return;
      items[idx].completed = !items[idx].completed;
      await setSetting('checklistItems', items);
      await rerender();
    });
  });

  // Delete item
  container.querySelectorAll('.checklist-delete-btn').forEach(btn0 => {
    const btn = btn0 as HTMLElement;
    btn.addEventListener('click', async () => {
      const items = ((await getSetting('checklistItems')) || []).filter((i: any) => i.id !== btn.dataset.cid);
      await setSetting('checklistItems', items);
      await rerender();
    });
  });

  // Toggle detail panel visibility (notes + photos)
  container.querySelectorAll('.checklist-detail-btn').forEach(btn0 => {
    const btn = btn0 as HTMLElement;
    btn.addEventListener('click', () => {
      const panel = container.querySelector(`#checklist-detail-${btn.dataset.cid}`) as HTMLElement | null;
      if (!panel) return;
      panel.hidden = !panel.hidden;
      btn.classList.toggle('active', !panel.hidden);
    });
  });

  // Auto-save notes on change; update has-detail indicator without a full rerender
  container.querySelectorAll('.checklist-notes-input').forEach(textarea0 => {
    const textarea = textarea0 as HTMLTextAreaElement;
    textarea.addEventListener('change', async () => {
      const items = (await getSetting('checklistItems')) || [];
      const idx = items.findIndex((i: any) => i.id === textarea.dataset.cid);
      if (idx === -1) return;
      const val = textarea.value.trim();
      items[idx].notes = val || undefined;
      await setSetting('checklistItems', items);
      const detailBtn = container.querySelector(`.checklist-detail-btn[data-cid="${textarea.dataset.cid}"]`);
      if (detailBtn) detailBtn.classList.toggle('has-detail', !!(val || items[idx].images?.length));
    });
  });

  // Wire media galleries for each custom item.
  // customItems is passed from the caller to avoid an extra DB read; falls back to a fresh read.
  const items = customItems ?? ((await getSetting('checklistItems')) || []);
  items.forEach((item: any) => {
    const wrap = container.querySelector(`#checklist-media-${item.id}`) as HTMLElement | null;
    if (!wrap) return;

    // Reads the latest refs from the DB so the gallery reflects every add/remove.
    const refreshGallery = async () => {
      const latest = (await getSetting('checklistItems')) || [];
      const cur = latest.find((i: any) => i.id === item.id) || item;
      // Refs in the setting, bytes in the `media` store: indices of the loaded list
      // line up with the stored array (loadMedia preserves order and count).
      renderMediaGallery(wrap, await loadMedia(cur.images), {
        onAdd: async newMedia => {
          const updated = (await getSetting('checklistItems')) || [];
          const idx = updated.findIndex((i: any) => i.id === item.id);
          if (idx === -1) return;
          updated[idx].images = [...(updated[idx].images || []), ...toMediaRefs(newMedia)];
          await setSetting('checklistItems', updated);
          const btn = container.querySelector(`.checklist-detail-btn[data-cid="${item.id}"]`);
          if (btn) btn.classList.add('has-detail');
          await refreshGallery();
        },
        onRemove: async (rmIdx: number) => {
          const updated = (await getSetting('checklistItems')) || [];
          const idx = updated.findIndex((i: any) => i.id === item.id);
          if (idx === -1) return;
          updated[idx].images = (updated[idx].images || []).filter((_: any, i: number) => i !== rmIdx);
          await setSetting('checklistItems', updated);
          const btn = container.querySelector(`.checklist-detail-btn[data-cid="${item.id}"]`);
          const notesEl = container.querySelector(`.checklist-notes-input[data-cid="${item.id}"]`) as HTMLTextAreaElement | null;
          if (btn) btn.classList.toggle('has-detail', !!(updated[idx]?.images?.length || notesEl?.value));
          await refreshGallery();
        },
      });
    };
    refreshGallery();
  });

  // Add new item
  const doAdd = async () => {
    const input = $('checklist-new-input') as HTMLInputElement | null;
    const label = input?.value.trim();
    if (!label) return;
    const items = (await getSetting('checklistItems')) || [];
    items.push({ id: crypto.randomUUID(), label, completed: false });
    await setSetting('checklistItems', items);
    await rerender();
  };

  $('checklist-add-btn')?.addEventListener('click', doAdd);
  $('checklist-new-input')?.addEventListener('keydown', e => { if (e.key === 'Enter') doAdd(); });
}

export function openPlantForm(): void {
  el.formTitle.textContent = 'Plant Info';
  state.formType = FORM_TYPE.PLANT;
  state.formImages = [];
  el.formBody.innerHTML = `
    <div class="fg">
      <label class="fg-label">Plant Name <span class="req">*</span></label>
      <input id="pf-name" class="f-input" type="text" placeholder="Enter plant name">
    </div>
    <div class="fg">
      <label class="fg-label">Description</label>
      <textarea id="pf-desc" class="f-textarea" placeholder="Brief description of the plant"></textarea>
    </div>
  `;
  getSetting('plantName').then(n => { if (n) ($('pf-name') as HTMLInputElement).value = n; });
  getSetting('plantDesc').then(d => { if (d) ($('pf-desc') as HTMLTextAreaElement).value = d; });
  el.backdrop.classList.add('open');
  el.sheet.style.display = 'flex';
  requestAnimationFrame(() => requestAnimationFrame(() => el.sheet.classList.add('open')));
}

/* ---- AREAS LIST ---- */
export async function renderAreasList(view: ListView | null = null): Promise<void> {
  await refreshAll();
  // sortByName's { name?: string } param triggers TS's weak-type-detection against
  // DbRecord's index signature ("no properties in common") — see detail.js's identical fix.
  const areas = [...(state.cache.areas || [])].sort(sortByName as (a: DbRecord, b: DbRecord) => number);

  el.main.innerHTML = `
    <div class="search-wrap">
      <span class="search-icon">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
      </span>
      <input id="list-search" class="search-input" type="search" placeholder="Search areas…" value="${esc(view?.search ?? '')}">
    </div>
    <div id="area-list" class="area-list"></div>
  `;

  const list = el.main.querySelector('#area-list') as HTMLElement;

  const render = () => {
    const q = (el.main.querySelector('#list-search') as HTMLInputElement | null)?.value?.toLowerCase() || '';
    const shown = q ? areas.filter(a => a.name?.toLowerCase().includes(q)) : areas;

    if (!shown.length) {
      list.innerHTML = areas.length === 0
        ? `<div class="empty"><svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg><h3>No Areas yet</h3><p>Tap <strong>+</strong> to add your first area.</p></div>`
        : `<div class="empty"><svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg><h3>No results</h3><p>Try a different search.</p></div>`;
      return;
    }

    list.innerHTML = shown.map(area => {
      const panelItems = (state.cache.panels  || []).filter(p => p.areaId === area.id);
      const panelIds   = new Set(panelItems.map(p => p.id));
      const counts = {
        panels:   panelItems.length,
        power:    (state.cache.power    || []).filter(p => panelIds.has(p.panelId)).length,
        safety:   (state.cache.safety   || []).filter(s => panelIds.has(s.panelId)).length,
        networks: (state.cache.networks || []).filter(n => n.assignedToType === 'Area' && n.assignedToId === area.id).length,
        assets:   (state.cache.assets   || []).filter(a => panelIds.has(a.panelId)).length,
      };
      return areaCardHTML(area, counts);
    }).join('');

    list.querySelectorAll('.area-card').forEach(card0 => {
      const card = card0 as HTMLElement;
      card.addEventListener('click', () => openDetail('areas', card.dataset.id as string));
    });
    list.querySelectorAll('.area-card-delete').forEach(btn0 => {
      const btn = btn0 as HTMLElement;
      btn.addEventListener('click', e => {
        e.stopPropagation();
        deleteItem('areas', btn.dataset.id as string, btn.dataset.name as string);
      });
    });
  };

  (el.main.querySelector('#list-search') as HTMLElement).addEventListener('input', render);
  render();
}

export function areaCardHTML(area: DbRecord, counts: { panels: number, power: number, safety: number, networks: number, assets: number }): string {
  const pct = calcAreaCompleteness(area);
  const barColor = completenessColor(pct);
  const countDefs = [
    { type: 'panels',   color: 'var(--c-panel)',   title: 'Panels',   n: counts.panels },
    { type: 'power',    color: 'var(--c-power)',   title: 'Power',    n: counts.power },
    { type: 'safety',   color: 'var(--c-safety)',  title: 'Safety',   n: counts.safety },
    { type: 'networks', color: 'var(--c-network)', title: 'Networks', n: counts.networks },
    { type: 'assets',   color: 'var(--c-asset)',   title: 'Assets',   n: counts.assets },
  ];
  return `
    <div class="area-card" data-id="${area.id}">
      <div class="area-card-header">
        <div class="area-card-name">${esc(area.name)}</div>
        <button class="area-card-delete" data-id="${area.id}" data-name="${esc(area.name)}" aria-label="Delete area">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>
        </button>
      </div>
      <div class="area-card-counts">
        ${countDefs.map(c => `
          <div class="area-count-item" style="color:${c.color}" title="${c.title}">
            ${entityIcon(c.type, 17)}
            <span>${c.n}</span>
          </div>
        `).join('')}
      </div>
      <div class="card-progress-wrap area-card-progress">
        <div class="card-progress-fill" style="width:${pct}%;background:${barColor}"></div>
      </div>
    </div>
  `;
}

/* ---- LIST VIEW ---- */
/** Cards renderList builds per batch: the first batch at once, the rest on scroll. */
const LIST_BATCH = 150;

/**
 * The entity list on screen, so a change to one of its records can update
 * that one card instead of rebuilding the page (see refreshViews).
 */
type ListController = {
  type: EntityType,
  /** Adds or updates one record's card in place (sorted, filtered, batched like the rest). */
  upsert(record: DbRecord): void,
  /**
   * Brings a record's card into view and flashes it, clearing the search and
   * filter if they hide it. False if the record isn't on this list.
   */
  reveal(id: string): boolean,
  /** Detaches the list's listeners from the long-lived #app-main. */
  dispose(): void,
};

/** The list currently on screen (null on non-list pages). */
let _activeList: ListController | null = null;

export async function renderList(type: EntityType, opts: { preFilter?: (item: DbRecord) => boolean, label?: string, plural?: string, chipField?: string, view?: ListView | null } = {}): Promise<void> {
  await loadCache(['areas', 'panels', 'power', 'safety', 'networks', 'assets']);
  const byName = sortByName as (a: DbRecord, b: DbRecord) => number;
  let items = state.cache[type] || [];
  if (opts.preFilter) items = items.filter(opts.preFilter);
  items = [...items].sort(byName);
  const cfg        = ENTITY[type];
  const cfgLabel   = opts.label  || cfg.label;
  const cfgPlural  = opts.plural || cfg.plural;

  const parentFilter = buildParentFilterChips(type, items, opts.chipField, opts.view?.chip);

  // Revoke card thumbnails from any previous list before replacing el.main content.
  // This covers direct calls (e.g., post-form-save paths) where renderPage() is not the entry.
  revokeBlobUrlsInContainer(el.main);
  el.main.innerHTML = `
    <div class="search-wrap">
      <span class="search-icon">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
      </span>
      <input id="list-search" class="search-input" type="search" placeholder="Search ${cfgPlural.toLowerCase()}…" value="${esc(opts.view?.search ?? '')}">
    </div>
    ${parentFilter.html}
    <div id="card-list" class="card-list"></div>
  `;

  parentFilter.bind(el.main);

  const list   = el.main.querySelector('#card-list') as HTMLElement;
  const search = el.main.querySelector('#list-search') as HTMLInputElement;
  let activeParent = parentFilter.active;
  let chipsHtml    = parentFilter.html;
  let observer: IntersectionObserver | null = null;
  /** The items passing the search and chip, in order; the first `rendered` have cards. */
  let shown: DbRecord[] = [];
  let rendered = 0;
  let sentinel: HTMLElement | null = null;

  const matches = (item: DbRecord): boolean => {
    const q = search.value.toLowerCase();
    const matchQ = !q || item.name?.toLowerCase().includes(q) || item.description?.toLowerCase().includes(q) || item.tag?.toLowerCase().includes(q);
    return !!matchQ && (activeParent === 'all' || matchParentChip(type, item, activeParent, opts.chipField));
  };

  const appendBatch = () => {
    if (!sentinel) return;
    const batch = shown.slice(rendered, rendered + LIST_BATCH);
    rendered += batch.length;
    sentinel.insertAdjacentHTML('beforebegin', batch.map(item => cardHTML(type, item)).join(''));
    if (rendered >= shown.length) { observer?.disconnect(); observer = null; sentinel.remove(); sentinel = null; return; }
    // Re-observing always delivers a fresh report, so if the end of the list is
    // still near the viewport (fast fling, tall screen) the next batch follows;
    // waiting for a visibility *change* alone can stall.
    if (observer) { observer.unobserve(sentinel); observer.observe(sentinel); }
  };

  const render = () => {
    // Revoke outgoing card thumbnail blob URLs before replacing the card list.
    // hydrateMediaThumbs() creates intentionally untracked URLs; they must be explicitly
    // revoked on every re-render to prevent unbounded accumulation toward the per-page
    // blob URL cap. Covers both the empty-state and populated-state branches below.
    revokeBlobUrlsInContainer(list);
    observer?.disconnect();
    observer = null;
    shown = items.filter(matches);
    rendered = 0;

    if (!shown.length) {
      sentinel = null;
      list.innerHTML = items.length === 0
        ? `<div class="empty"><svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg><h3>No ${cfgPlural} yet</h3><p>Tap <strong>+</strong> to add your first ${cfgLabel.toLowerCase()}.</p></div>`
        : `<div class="empty"><svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg><h3>No results</h3><p>Try a different search or filter.</p></div>`;
      return;
    }

    // Large plants have thousands of records: build the first batch of cards now
    // and the rest as the user scrolls near the end, rather than laying out every
    // card up front. Search and the filter chips always cover all items.
    list.innerHTML = '';
    sentinel = document.createElement('div');
    sentinel.className = 'card-list-sentinel';
    sentinel.style.height = '1px'; // a zero-height target may never report as intersecting
    list.appendChild(sentinel);
    if (shown.length > LIST_BATCH && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (entries.some(en => en.isIntersecting)) appendBatch();
      }, { rootMargin: '800px 0px' });
      appendBatch();
      if (sentinel) observer?.observe(sentinel);
    } else {
      while (rendered < shown.length) appendBatch();
    }
  };

  /** Rebuilds the chip row if the set of chips changed (e.g. a record with a new Device Class). */
  const syncChips = () => {
    const next = buildParentFilterChips(type, items, opts.chipField, activeParent);
    if (next.html === chipsHtml) return;
    chipsHtml = next.html;
    const tpl = document.createElement('template');
    tpl.innerHTML = next.html.trim();
    const current = el.main.querySelector('#filter-chips');
    if (current) current.replaceWith(...tpl.content.childNodes);
    else el.main.querySelector('.search-wrap')?.after(...tpl.content.childNodes);
    next.bind(el.main);
    activeParent = next.active;
  };

  const cardEl = (id: string) => list.querySelector<HTMLElement>(`.card[data-id="${CSS.escape(id)}"]`);

  // One delegated listener covers every card, including later batches.
  list.addEventListener('click', e => {
    const target = e.target as HTMLElement;
    const del = target.closest('.card-delete-btn') as HTMLElement | null;
    if (del && list.contains(del)) {
      e.stopPropagation();
      deleteItem(type, del.dataset.id as string, del.dataset.name as string);
      return;
    }
    const card = target.closest('.card') as HTMLElement | null;
    if (card && list.contains(card) && card.dataset.id) openDetail(type, card.dataset.id);
  });

  // #app-main outlives this list: its listener goes when the list does.
  const listeners = new AbortController();
  search.addEventListener('input', render);
  el.main.addEventListener('chip-change', e => { activeParent = (e as CustomEvent).detail; render(); }, { signal: listeners.signal });
  render();
  // Restoring a scroll position (an in-place refresh): build enough batches to
  // reach it, or the scroll would stop short at the end of the first batch.
  const want = opts.view?.scrollTop ?? 0;
  while (rendered < shown.length && el.main.scrollHeight - el.main.clientHeight < want) appendBatch();

  _activeList?.dispose();
  _activeList = {
    type,
    upsert(record) {
      const keep = !opts.preFilter || opts.preFilter(record);
      const at = items.findIndex(i => i.id === record.id);
      if (at !== -1) items.splice(at, 1);
      if (keep) {
        const pos = items.findIndex(i => byName(record, i) < 0);
        items.splice(pos === -1 ? items.length : pos, 0, record);
      }
      syncChips();

      const wasShown = shown.findIndex(i => i.id === record.id);
      const existing = cardEl(record.id as string);
      if (wasShown !== -1) shown.splice(wasShown, 1);
      if (existing) { revokeBlobUrlsInContainer(existing); existing.remove(); rendered--; }
      // The empty state can't take a card: rebuild instead.
      if (!keep || !matches(record)) { if (!shown.length) render(); return; }
      if (!shown.length) { render(); return; }

      const pos = shown.findIndex(i => byName(record, i) < 0);
      const idx = pos === -1 ? shown.length : pos;
      shown.splice(idx, 0, record);
      // Past the cards built so far: its batch will build it.
      if (idx > rendered) return;
      const next = shown[idx + 1] ? cardEl(shown[idx + 1].id as string) : null;
      const anchor = next ?? sentinel;
      const tpl = document.createElement('template');
      tpl.innerHTML = cardHTML(type, record).trim();
      if (anchor) anchor.before(tpl.content); else list.appendChild(tpl.content);
      rendered++;
    },
    reveal(id) {
      if (!items.some(i => i.id === id)) return false;
      if (!shown.some(i => i.id === id)) {
        // The search or filter hides it: show everything, then find it.
        search.value = '';
        activeParent = 'all';
        el.main.querySelectorAll('#filter-chips .chip').forEach(c => c.classList.toggle('active', (c as HTMLElement).dataset.val === 'all'));
        render();
      }
      const idx = shown.findIndex(i => i.id === id);
      while (rendered <= idx && sentinel) appendBatch();
      const card = cardEl(id);
      if (!card) return false;
      flashRecord(card);
      return true;
    },
    dispose() { listeners.abort(); observer?.disconnect(); },
  };
}

export function _cardLocationLine(type: EntityType, item: DbRecord, cfg: EntityConfig): string {
  const panel = resolveRefName('panels', item.panelId);
  const area  = resolveRefName('areas', item.areaId);
  if (panel && area) return `${area} / ${panel}`;
  if (panel) return panel;
  if (area) return area;
  return type === 'assets' ? '' : (cfg.getSubtitle ? cfg.getSubtitle(item, state.refs) : '');
}

export function _cardNetworkLine(type: EntityType, item: DbRecord, contextNetworkId?: string): string {
  if (type !== 'assets') return '';
  if (item.assetClass === 'PLC') {
    // A PLC rack has no network connection of its own — each Controller/
    // Communication slot does, via slot.networkPorts[] — so aggregate across
    // slots rather than reading getEntityNetworkPorts(item) directly.
    const parts = (item.slots || [])
      .filter((s: any) => CARD_TYPE_NET_TYPES.has(s.cardType))
      .flatMap((s: any) => formatNetworkPortLabels(getEntityNetworkPorts(s), contextNetworkId));
    return parts.join(', ');
  }
  return formatNetworkPortLabels(getEntityNetworkPorts(item), contextNetworkId).join(', ');
}

export function _cardCountsHtml(item: DbRecord, cfg: EntityConfig): string {
  const allChildren = [
    ...(cfg.getChildren || []),
    ...(cfg.subclassChildren?.[item?.assetSubclass] || []),
  ];
  const counts = allChildren.map(child => {
    const all = (state.cache as Record<string, DbRecord[]>)[child.store] || [];
    // child.filter isn't part of EntityConfig['getChildren']'s current typedef — same
    // defensive dead-code pattern as rel.filter in operations.js, refFilter/readOnly
    // in form.js, and child.filter/extraPresets in detail.js's buildChildSections.
    const childFilter = (child as any).filter;
    const n = child.countFn
      ? child.countFn(all, item.id ?? '')
      : childFilter
        ? all.filter(i => i[child.field] === item.id && childFilter(i)).length
        : all.filter(i => i[child.field] === item.id).length;
    return { store: child.store, label: child.label, n };
  });
  return counts.length ? `
    <div class="card-counts">
      ${counts.map(c => `
        <div class="card-count-item" style="color:${(ENTITY as Record<string, EntityConfig>)[c.store].color}" title="${esc(c.label)}">
          ${entityIcon(c.store, 14)}<span>${c.n}</span>
        </div>`).join('')}
    </div>` : '';
}

/**
 * List-card thumbnail: the entity-type icon placeholder, upgraded to the record's
 * first photo thumbnail by hydrateMediaThumbs(). The resulting <img> uses an
 * untracked object URL — callers revoke it with revokeBlobUrlsInContainer()
 * before replacing the card list.
 */
export function cardThumbHtml(type: EntityType, item: DbRecord): string {
  const cfg = ENTITY[type];
  const first = getFirstMedia(item);
  // The icon placeholder carries data-media-id; hydrateMediaThumbs() (media.ts)
  // swaps it for the stored thumbnail once loaded, or leaves the icon if missing.
  const mediaAttr = isMediaRef(first) ? ` data-media-id="${esc(first.mediaId)}"` : '';
  return `<div class="card-thumb-ph"${mediaAttr} style="color:${cfg.color};background:${cfg.bgColor}">${entityIcon(type, 24)}</div>`;
}

export function cardHTML(type: EntityType, item: DbRecord, { contextNetworkId }: { contextNetworkId?: string } = {}): string {
  const cfg  = ENTITY[type];
  const classLine = type === 'assets' && item.assetClass
    ? (item.assetSubclass ? `${item.assetClass} — ${item.assetSubclass}` : item.assetClass)
    : '';
  const locationLine = _cardLocationLine(type, item, cfg);
  const networkLine  = _cardNetworkLine(type, item, contextNetworkId);
  const thumb = cardThumbHtml(type, item);
  const countsHtml = _cardCountsHtml(item, cfg);

  const trashIcon = ICON_TRASH;
  const pct = calcCompleteness(type, item);
  const barColor = completenessColor(pct);

  let progressHtml;
  if (type === 'panels') {
    const devPct = calcPanelDevicesCompleteness(item.id ?? '');
    const devColor = devPct !== null ? completenessColor(devPct) : 'var(--border)';
    progressHtml = `
      <div class="card-progress-multi">
        <div class="cpr-row">
          <span class="cpr-label">Panel</span>
          <div class="cpr-track"><div class="cpr-fill" style="width:${pct}%;background:${barColor}"></div></div>
          <span class="cpr-pct" style="color:${barColor}">${pct}%</span>
        </div>
        <div class="cpr-row">
          <span class="cpr-label">Devices</span>
          <div class="cpr-track"><div class="cpr-fill" style="width:${devPct ?? 0}%;background:${devColor}"></div></div>
          <span class="cpr-pct" style="color:${devColor}">${devPct !== null ? devPct + '%' : '—'}</span>
        </div>
      </div>`;
  } else {
    progressHtml = `
      <div class="card-progress-wrap">
        <div class="card-progress-fill" style="width:${pct}%;background:${barColor}"></div>
      </div>`;
  }

  return `
    <div class="card" data-id="${item.id}">
      <div class="card-row">
        ${thumb}
        <div class="card-body">
          <div class="card-name-row">
            <div class="card-name">${esc(item.name)}${classLine ? ` <span class="card-class-inline">${esc(classLine)}</span>` : ''}</div>
            <button class="card-delete-btn" data-id="${item.id}" data-name="${esc(item.name)}" aria-label="Delete">${trashIcon}</button>
          </div>
          ${locationLine ? `<div class="card-location">${esc(locationLine)}</div>` : ''}
          ${networkLine ? `<div class="card-network">${esc(networkLine)}</div>` : ''}
          ${item.description ? `<div class="card-desc">${esc(item.description)}</div>` : ''}
          ${countsHtml}
        </div>
      </div>
      ${progressHtml}
    </div>
  `;
}

/* ---- PARENT FILTER CHIPS ---- */
// Returns { html, bind } where html is the chip row markup and bind(container)
// wires click events. Split so the caller can inject html first, then call bind.
/**
 * `active` pre-selects a chip (an in-place refresh keeping the user's filter);
 * it falls back to "All" if that chip no longer exists. The returned `active`
 * is the chip actually selected.
 */
export function buildParentFilterChips(type: EntityType, items: DbRecord[], chipFieldKey?: string, active: string = 'all'): { html: string, bind: (container: Element) => void, active: string } {
  const bindChips = (container: Element) => {
    const chips = container.querySelector('#filter-chips');
    if (!chips) return;
    chips.addEventListener('click', e => {
      const chip = (e.target as Element | null)?.closest('.chip') as HTMLElement | null;
      if (!chip) return;
      chips.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      container.dispatchEvent(new CustomEvent('chip-change', { detail: chip.dataset.val }));
    });
  };

  const NO_CHIPS = { html: '', bind: () => {}, active: 'all' };
  /** The chip row: "All" plus one chip per option, with `active` selected if it is still offered. */
  const chipRow = (options: Array<{ val: string, label: string }>) => {
    const selected = options.some(o => o.val === active) ? active : 'all';
    const chip = (val: string, label: string) =>
      `<button class="chip${val === selected ? ' active' : ''}" data-val="${esc(val)}">${esc(label)}</button>`;
    const html = `
      <div class="chips" id="filter-chips">
        ${chip('all', 'All')}
        ${options.map(o => chip(o.val, o.label)).join('')}
      </div>
    `;
    return { html, bind: bindChips, active: selected };
  };

  const parentField = chipFieldKey
    ? ENTITY[type]?.fields.find(f => f.key === chipFieldKey)
    : ENTITY[type]?.fields.find(f => f.type === 'ref' && (f.required || f.filterChip));
  if (parentField) {
    // chipFieldKey (when the caller supplies one) and the required/filterChip fallback
    // are both expected by convention to resolve to a 'ref' field — RefFieldDef is the
    // only FieldDef variant with refStore, but .find()'s return type doesn't carry that
    // guarantee through as a narrowed type, so cast rather than re-deriving it.
    const refStore = (parentField as RefFieldDef).refStore;
    const parentIds = [...new Set(items.map(i => i[parentField.key]).filter(Boolean))];
    const hasUnassigned = items.some(i => !i[parentField.key]);
    if (!parentIds.length && !hasUnassigned) return NO_CHIPS;
    // .filter(Boolean) narrows out undefined entries at runtime but TS can't infer that
    // from a plain truthiness check — cast back to the non-undefined element type.
    const parents = parentIds.map(id => state.refs[refStore]?.[id]).filter(Boolean) as DbRecord[];
    if (!parents.length && !hasUnassigned) return NO_CHIPS;
    return chipRow([
      ...parents.map(p => ({ val: p.id as string, label: p.name as string })),
      ...(hasUnassigned ? [{ val: 'unassigned', label: 'Unassigned' }] : []),
    ]);
  }

  // enumFilterChip is declared only on EnumFieldDef, not the shared FieldDef union —
  // same rationale as the RefFieldDef cast above.
  const enumField = ENTITY[type]?.fields.find(f => (f as any).enumFilterChip);
  if (enumField) {
    const values = [...new Set(items.map(i => i[enumField.key]).filter(Boolean))];
    if (!values.length) return NO_CHIPS;
    return chipRow(values.map(v => ({ val: String(v), label: String(v) })));
  }

  return NO_CHIPS;
}

export function matchParentChip(type: EntityType, item: DbRecord, parentId: string, chipFieldKey?: string): boolean {
  const field = chipFieldKey
    ? ENTITY[type]?.fields.find(f => f.key === chipFieldKey)
    : ENTITY[type]?.fields.find(f => f.type === 'ref' && (f.required || f.filterChip));
  if (field?.type === 'ref') {
    if (parentId === 'unassigned') return !item[field.key];
    return item[field.key] === parentId;
  }
  if (!chipFieldKey) {
    const enumField = ENTITY[type]?.fields.find(f => (f as any).enumFilterChip);
    if (enumField) return item[enumField.key] === parentId;
  }
  return true;
}

/* ============================================================
   DETAIL VIEW
   ============================================================ */

/* renderDetail, renderSlotDetail, renderEntityDetail, buildEditableFieldHtml,
   buildCollapsibleCard, getSlotLinkedRacks, slotLinkedRackCardHTML,
   buildChildSections, flushOrBlockPendingAutosave, resetAutosaveSession
   are defined in js/renderers/detail.js (loaded before this file). */

/* ============================================================
   FORM RENDERING
   ============================================================ */

/* renderForm, renderSlotForm, renderEntityForm, buildFormField,
   populateAssignId, filterPowerByPanel are in js/renderers/form.js. */

/* saveForm, savePickerForm, saveSlotForm, savePlantForm, saveEntityForm,
   deleteItem, cascadeDeleteItem, _stripMediaAndSystemFields, showChildSelector,
   uniqueCopyName, duplicateItem, showExportOptions, exportData, importData,
   processImportFile are defined in js/operations.js (loaded before this file). */


/* ============================================================
   WIRE UP GLOBAL EVENTS
   ============================================================ */

/* wireEvents is defined in js/events.js (loaded before this file). */

/* ============================================================
   INIT & PWA LIFECYCLE
   ============================================================ */

/* init, initInstallPrompt, initUpdateBanner are defined in js/init.js (loaded after this file). */
