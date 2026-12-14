import type { EntityConfig, EntityType } from './entity-config.js';

import { ENTITY } from './entity-config.js';
import { $, el, state } from './state.js';
import { processImportFile, saveForm } from './operations.js';
import { closeDetail, closeSheet, initDetailResizeHandle, navigate, openSheet, toggleHistoryPanel, wireHistoryPanelDismiss } from './app.js';
import { closeQuickAdd, openQuickAdd, saveQuickAdd } from './renderers/quick-add.js';
import { flushPendingAutosave } from './renderers/detail.js';
/* ============================================================
   EVENT WIRING
   Depends on: state.js, app.js (navigate, openSheet, closeDetail,
   closeSheet, saveForm, toggleHistoryPanel), operations.js (processImportFile)
   ============================================================ */

declare global {
  interface Window {
    /** Called by index.html's service-worker script before an update reload. */
    __beforeAppReload?: () => Promise<void>;
  }
}

export function wireEvents(): void {
  // Bottom nav — navigate is async; fire-and-forget is intentional here
  el.nav.addEventListener('click', e => {
    const btn = (e.target as Element | null)?.closest('.nav-btn');
    if (btn) navigate((btn as HTMLElement).dataset.page as string);
  });

  // Back button — closeDetail is async; must await so the confirm dialog
  // blocks any further action until the user responds
  el.backBtn.addEventListener('click', async () => {
    if (state.detailType) {
      await closeDetail();
    }
  });

  // Add button — opens the Quick Add modal; pre-selects the current page's entity
  // type when on an entity list page, otherwise shows the type-selector bar.
  el.addBtn.addEventListener('click', () => {
    openQuickAdd(state.page);
  });

  // Quick Add modal — cancel, save, backdrop
  el.qaCancel.addEventListener('click', closeQuickAdd);
  el.qaSave.addEventListener('click', () => void saveQuickAdd());
  el.qaBackdrop.addEventListener('click', closeQuickAdd);

  // Form save / cancel
  el.formSave.addEventListener('click', saveForm);
  el.formCancel.addEventListener('click', closeSheet);

  // Backdrop tap closes sheet
  el.backdrop.addEventListener('click', closeSheet);

  // Recent Changes (autosave undo history) toggle — see B4 of the autosave plan
  el.historyToggle.addEventListener('click', toggleHistoryPanel);
  wireHistoryPanelDismiss();

  // Autosave data-loss guard (Risk 6): warn on tab close/refresh while a debounced
  // detail-panel edit hasn't been written to IndexedDB yet.
  window.addEventListener('beforeunload', e => {
    if (state.hasPendingAutosave) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // Save a pending edit the moment the page may be going away, not 1.1 s later:
  // a backgrounded mobile PWA (app switch, screen lock) can be killed by the OS
  // without any further event. Invalid edits are left pending, as everywhere.
  const flushNow = () => { if (state.hasPendingAutosave) void flushPendingAutosave(); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushNow(); });
  window.addEventListener('pagehide', flushNow);

  // index.html's service-worker script reloads the page when an update takes
  // control (after "Update Now" here or in another tab); it waits on this first.
  window.__beforeAppReload = async () => { await flushPendingAutosave(); };

  // Hash change
  window.addEventListener('hashchange', () => {
    const hash = window.location.hash.replace('#', '') || 'home';
    if ((ENTITY as Record<string, EntityConfig>)[hash] || hash === 'home' || hash === 'checklist') {
      if (hash !== state.page) navigate(hash);
    }
  });

  // Import file input
  ($('import-file-input') as HTMLElement).addEventListener('change', async e => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (file) {
      await processImportFile(file);
      (e.target as HTMLInputElement).value = '';
    }
  });

  // Detail-pane drag-to-resize (desktop only — no-ops on mobile/tablet)
  initDetailResizeHandle();
}
