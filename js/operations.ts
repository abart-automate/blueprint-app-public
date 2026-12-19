import type { DbRecord } from './db.js';
import type { AssetChildLookup, EntityConfig, EntityType, FieldDef } from './entity-config.js';
import type { MediaFields, MediaRef, StoredMediaEntry } from './media.js';
import type { JsonExportData, JsonExportRoot } from './json-format.js';
import type { ExportRoot, ScopeSource } from './export-scope.js';

import { ENTITY_STORES, getAll, getAllKeys, getById, getSetting, remove, removeMany, replaceStores, setSetting, upsert } from './db.js';
import { ASSET_CLASS_NETWORK_PORTS, CARD_TYPE_IO_TYPES, CARD_TYPE_NET_TYPES, CARD_TYPE_TERMINAL_TYPES, ENTITY, FORM_TYPE, LEGACY_ASSET_NETWORK_KEYS, PLC_CARD_TYPE_FIELDS, SWITCH_VLAN_LIMITS, linksViaNetworkPort } from './entity-config.js';
import { $, confirm, confirmThreeWay, el, freshRecords, promptInput, refreshAll, showToast, state } from './state.js';
import { assertNever, dropOtherTypeFields, errorMessage, esc, getEffectiveFields, isSwitchAsset, itemTables, renumberSlots, withAddedNetworkPort, withoutIpAddresses } from './utils.js';
import { classifyMediaEntry, collectEntityMedia, countInlineEntries, importInlineMedia, isMediaRef, mapEntityMediaAsync, revokeAllMediaUrls, sanitizeFilename, toMediaRef, toMediaRefs } from './media.js';
import { collectReferencedMediaIds } from './media-migration.js';
import { flushPendingAutosave, renderDetail, resetAutosaveSession } from './renderers/detail.js';
import { savePartsLibForm } from './parts-library.js';
import { _closeDetailImmediate, closeSheet, leaveDeletedDetail, loadEditHistory, openDetail, refreshHistoryUi, refreshViews, renderPage } from './app.js';
import { stripDeletedRefs, withSlotUids } from './integrity.js';
import { confirmLargeExport, deliverExport, estimateMediaBytes, exportExcel, exportToZip, formatBytes, hideExportProgress, openJsonExportFile, showExportProgress, updateProgress } from './export.js';
import { buildJsonExportBlob, forEachMediaRecord, mapRowMediaRecords } from './json-format.js';
import { collectExportScope, createExportScopeCollector } from './export-scope.js';
import { processXlsxImport } from './import.js';
import { mergeJsonImport } from './json-merge.js';
/* ============================================================
   DATA OPERATIONS
   Depends on: entity-config.js, state.js, utils.js, db.js,
   renderers/detail.js, app.js (closeSheet, closeDetail, openSheet,
   openDetail, renderPage, renderDetail)
   ============================================================ */

/**
 * Reads a DOM element by id and casts it to a form-control type — a local
 * shorthand for the `$('f-key')` + cast pattern repeated throughout this
 * file's DOM-reading save handlers.
 */
export function _field(id: string): HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null {
  return $(id) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
}

export const _getChildren = (type: EntityType): EntityConfig['getChildren'] => ENTITY[type]?.getChildren ?? [];

/**
 * Dispatcher: routes to the appropriate save handler based on state.formType.
 */
let _saveInFlight = false;

export async function saveForm(): Promise<void> {
  // One save at a time: a double-click (or a second tap while a slow save —
  // media freshening, IndexedDB — is still running) used to run the whole
  // save twice, creating a duplicate record for a new item.
  if (_saveInFlight) return;
  _saveInFlight = true;
  const wasDisabled = el.formSave.disabled;
  el.formSave.disabled = true;
  try {
    await saveFormNow();
  } finally {
    _saveInFlight = false;
    // closeSheet() already reset the button if the form closed; otherwise
    // (validation failed, form still open) give it back.
    if (state.formType !== null) el.formSave.disabled = wasDisabled;
  }
}

async function saveFormNow(): Promise<void> {
  // A sheet form can be opened over the detail panel; let any pending/in-flight
  // detail-panel write land first so the form's save (and the detail re-render
  // after it) builds on the latest stored record.
  if (state.detailType) await flushPendingAutosave();
  const type = state.formType;
  if (type === null) return saveEntityForm(); // formType is always set while a form is open; matches prior if-chain's fallthrough
  switch (type) {
    case FORM_TYPE.PICKER:    return savePickerForm();
    case FORM_TYPE.PLC_SLOT:  return saveSlotForm();
    case FORM_TYPE.PLANT:     return savePlantForm();
    case FORM_TYPE.PARTS_LIB: return savePartsLibForm();
    case 'areas':
    case 'panels':
    case 'power':
    case 'safety':
    case 'networks':
    case 'assets':
      return saveEntityForm();
    default:
      return assertNever(type);
  }
}

export async function savePickerForm(): Promise<void> {
  const { childType, parentField, parentId, selected } = state.pickerMeta || {};
  if (!selected?.size) return;
  for (const id of selected) {
    const existing = (state.refs as Record<string, Record<string, DbRecord>>)[childType]?.[id];
    if (!existing) continue;
    // From a network page the device gets a port on it, not a networkId (NET-04).
    await upsert(childType, linksViaNetworkPort(childType, parentField)
      ? withAddedNetworkPort(existing, parentId)
      : { ...existing, [parentField]: parentId });
  }
  const count = selected.size;
  const pcfg  = (ENTITY as Record<string, EntityConfig>)[childType];
  closeSheet();
  showToast(`${count} ${pcfg.label}${count > 1 ? 's' : ''} assigned`, 'success');
  await refreshViews();
}

export async function saveSlotForm(): Promise<void> {
    const { rackId, slotNumber } = state.formPreset as { rackId: string, slotNumber: number };
    const rack     = state.refs.assets?.[rackId];
    if (!rack) { showToast('Rack not found', 'error'); return; }
    const cardType = _field('f-cardType')?.value || '';
    // Card Type must be selected before type-specific sections (IO points, terminal wiring,
    // network ports) can be collected — reject early so the user gets clear feedback.
    if (!cardType) { showToast('Card Type is required', 'error'); return; }
    const slotData: Record<string, any> = {
      slotNumber,
      name:            _field('f-name')?.value.trim()            || '',
      cardType,
      partNumber:      _field('f-partNumber')?.value.trim()      || '',
      firmwareVersion: _field('f-firmwareVersion')?.value.trim() || '',
    };
    for (const f of PLC_CARD_TYPE_FIELDS[cardType] || []) {
      const el2 = _field(`f-${f.key}`);
      if (el2) slotData[f.key] = f.type === 'ref' ? (el2.value || '') : el2.value.trim();
    }
    // ioPoints and powerBus only apply to I/O card types (Analog/Digital);
    if (CARD_TYPE_IO_TYPES.has(cardType)) {
      slotData.ioPoints = state.formIoPoints.map(r => ({...r}));
      slotData.powerBus = state.formPowerBus
        .filter(e => e.refId)
        .map(e => ({ type: e.type, refId: e.refId, wiring: (e.wiring as any[]).filter(w => w.terminal || w.label) }));
    }
    // Terminal Block Wiring applies to Analog, Digital, and Specialty cards.
    // Blank rows (both fields empty) are filtered out to keep stored data clean.
    if (CARD_TYPE_TERMINAL_TYPES.has(cardType)) {
      slotData.terminalWiring = (state.formItemTables.terminalWiring || [])
        .filter(r => r.terminal || r.label);
    }
    // Network Ports apply to Controller and Communication cards.
    // All ports are kept even without a network selected so port entries are
    // not silently lost while the user is still configuring them.
    if (CARD_TYPE_NET_TYPES.has(cardType)) {
      slotData.networkPorts = state.formSlotNetworkPorts.map(p => ({...p}));
    }
    const slots = [...(rack.slots || [])];
    const idx   = slots.findIndex(s => s.slotNumber === slotNumber);
    // Editing an existing card keeps its stable uid (undo history and switch-port
    // wiring find the card by it — see js/integrity.ts).
    if (idx >= 0) slots[idx] = { ...slotData, uid: slots[idx].uid }; else slots.push(slotData);
    // Renumber after every mutation so slotNumber always matches array index.
    const numbered = withSlotUids(renumberSlots(slots));
    const savedSlot = numbered.find(s => s.slotNumber === (idx >= 0 ? idx : numbered.length - 1));
    const ipError = savedSlot ? validateSlotUniqueIp(rackId, savedSlot, state.cache.assets || []) : null;
    if (ipError) { showToast(ipError, 'error'); return; }
    try {
      await upsert('assets', { ...rack, slots: numbered });
      closeSheet();
      showToast('Card saved', 'success');
      await refreshViews({ type: 'assets', id: rackId });
    } catch (err) {
      // Surface hidden exceptions (quota exceeded, transaction failure, etc.)
      // that would otherwise be swallowed as unhandled promise rejections.
      showToast('Failed to save card', 'error');
      console.error('[saveSlotForm]', err);
    }
}

export async function savePlantForm(): Promise<void> {
  const name = _field('pf-name')?.value.trim();
  if (!name) { showToast('Plant name is required', 'error'); return; }
  await setSetting('plantName', name);
  await setSetting('plantDesc', _field('pf-desc')?.value.trim() || '');
  closeSheet();
  showToast('Plant info saved', 'success');
  renderPage();
}

/**
 * Returns an error string if any IP address in item conflicts with another asset,
 * or null if the IP is unique. Checks the primary ipAddress field, switchNetworks
 * entries, and networkPorts entries — a device can carry IPs in any of these.
 */
type IpAssignment = { networkId: string, ipAddress: string };

/**
 * The IP assignments an asset or PLC card makes itself: legacy scalar, switch
 * VLANs, network ports. Addresses are trimmed, so a stray space can't make a
 * duplicate look different (NET-09).
 */
function ownIpAssignments(obj: Record<string, any>): IpAssignment[] {
  const out: IpAssignment[] = [];
  const add = (networkId: string | undefined, ip: unknown) => {
    const ipAddress = typeof ip === 'string' ? ip.trim() : '';
    if (ipAddress && networkId) out.push({ networkId, ipAddress });
  };
  add(obj.networkId, obj.ipAddress);
  for (const sn of obj.switchNetworks || []) add(sn.networkId, sn.ipAddress);
  for (const p of obj.networkPorts || []) add(p.networkId, p.ipAddress);
  return out;
}

/**
 * Every IP in use across `allAssets`, including PLC cards' network ports
 * (previously ignored, so a card and an HMI could share an address).
 * `skip` excludes the thing being validated: a whole asset, or one card.
 */
function ipUsesExcept(allAssets: DbRecord[], skip: { assetId?: string, rackId?: string, slotNumber?: number }): Array<IpAssignment & { owner: string }> {
  const uses: Array<IpAssignment & { owner: string }> = [];
  for (const a of allAssets) {
    if (a.id === skip.assetId) continue;
    for (const u of ownIpAssignments(a)) uses.push({ ...u, owner: a.name });
    for (const slot of a.slots || []) {
      if (a.id === skip.rackId && slot.slotNumber === skip.slotNumber) continue;
      const owner = `${a.name} Slot ${slot.slotNumber}${slot.name ? ` (${slot.name})` : ''}`;
      for (const u of ownIpAssignments(slot)) uses.push({ ...u, owner });
    }
  }
  return uses;
}

function ipConflictMessage(mine: IpAssignment[], others: Array<IpAssignment & { owner: string }>): string | null {
  // The same address twice on one device or card (e.g. two ports) is a conflict too.
  const seen = new Set<string>();
  for (const { networkId, ipAddress } of mine) {
    const k = `${networkId}|${ipAddress}`;
    if (seen.has(k)) return `IP ${ipAddress} is already used by another port on this device`;
    seen.add(k);
  }
  for (const { networkId, ipAddress } of mine) {
    const owners = new Set(others.filter(o => o.networkId === networkId && o.ipAddress === ipAddress).map(o => o.owner));
    if (owners.size) return `IP ${ipAddress} already used by: ${[...owners].join(', ')}`;
  }
  return null;
}

/** Error string if `item` (an asset) uses an IP already taken on the same network, else null. */
export function validateUniqueIp(item: Record<string, any>, allAssets: DbRecord[]): string | null {
  return ipConflictMessage(ownIpAssignments(item), ipUsesExcept(allAssets, { assetId: item.id }));
}

/** Same check for one PLC card (by its current slotNumber in rack `rackId`). */
export function validateSlotUniqueIp(rackId: string, slot: Record<string, any>, allAssets: DbRecord[]): string | null {
  return ipConflictMessage(ownIpAssignments(slot), ipUsesExcept(allAssets, { rackId, slotNumber: slot.slotNumber }));
}

/**
 * Error string if `item` (a network) is no longer Ethernet but a switch still
 * uses it as a VLAN, else null. VLANs are Ethernet-only, so the type change
 * would leave the switch on a network it can't carry (NET-18).
 */
export function validateNetworkVlanUse(item: Record<string, any>, allAssets: DbRecord[]): string | null {
  if (!item.id || item.networkType === 'Ethernet') return null;
  const users = allAssets.filter(a => a.switchNetworks?.some((sn: any) => sn.networkId === item.id)).map(a => a.name);
  if (!users.length) return null;
  return `VLANs must be Ethernet, and ${users.join(', ')} ${users.length > 1 ? 'use' : 'uses'} this network as a VLAN. Remove it there first.`;
}

/**
 * Error string if a switch (or router) carries more VLANs than its subtype
 * allows (SWITCH_VLAN_LIMITS), else null. The VLAN table only hides its Add
 * button at the limit, so changing a Router to Unmanaged kept both VLANs (NET-06).
 */
export function validateSwitchVlanLimit(item: Record<string, any>): string | null {
  if (item.assetClass !== 'Network Switch') return null;
  const limit = SWITCH_VLAN_LIMITS[item.assetSubclass ?? ''];
  const count = (item.switchNetworks || []).filter((sn: any) => sn.networkId).length;
  if (limit == null || count <= limit) return null;
  return `A ${item.assetSubclass} switch has at most ${limit} VLAN${limit > 1 ? 's' : ''}, and this one has ${count}. Remove ${count - limit} first.`;
}

/**
 * The network rules a save must pass beyond names, IPs and required fields:
 * VLAN networks stay Ethernet (NET-18) and switches keep within their VLAN
 * limit (NET-06). Shared by the sheet form and detail autosave.
 * @returns The error and the key of the field to point the user at, or null.
 */
export function validateNetworkRules(type: EntityType, item: Record<string, any>, allAssets: DbRecord[]): { message: string, fieldKey: string } | null {
  if (type === 'networks') {
    const message = validateNetworkVlanUse(item, allAssets);
    return message ? { message, fieldKey: 'networkType' } : null;
  }
  if (type === 'assets') {
    const message = validateSwitchVlanLimit(item);
    return message ? { message, fieldKey: 'assetSubclass' } : null;
  }
  return null;
}

/**
 * Returns an error string if any other item in the store already has the same name, or null.
 */
export function validateUniqueName(type: EntityType, item: Record<string, any>): string | null {
  const nameVal = item.name?.trim();
  if (!nameVal) return null;
  const conflict = (state.cache[type] || []).find(i => i.id !== item.id && i.name === nameVal);
  return conflict ? `Name "${nameVal}" is already in use` : null;
}

/**
 * Returns the first field config that is required but empty, or null if all required fields pass.
 */
export function validateRequiredFields(type: EntityType, item: Record<string, any>): FieldDef | null {
  for (const f of getEffectiveFields(type, item)) {
    if (f.required && !item[f.key]) return f;
  }
  return null;
}

/**
 * Saves the currently-open entity form. Uses getEffectiveFields() for a single-pass
 * field read covering base, protocol, class, subclass, and network-type fields.
 * Switch/Router port and network tables are read from form state, not DOM inputs.
 */
export async function saveEntityForm(): Promise<void> {
  const type = state.formType as EntityType;
  const cfg = ENTITY[type];
  const item: Record<string, any> = state.formId ? (await getById(type, state.formId)) || {} : {};

  // Capture areaId before fields are overwritten; undefined means "not a panel edit" (no cascade).
  const oldPanelAreaId = (type === 'panels' && state.formId) ? item.areaId : undefined;

  // Pre-seed type discriminators from the DOM so getEffectiveFields resolves conditional field
  // sets (classFields, subclassFields, protocolFields) correctly when item starts empty for
  // new entities. The main loop overwrites these again — no data is lost.
  if (type === 'assets') {
    if (_field('f-assetClass'))    item.assetClass    = (_field('f-assetClass') as HTMLInputElement).value    || '';
    if (_field('f-assetSubclass')) item.assetSubclass = (_field('f-assetSubclass') as HTMLInputElement).value || '';
  }
  if (type === 'networks') {
    if (_field('f-networkType'))   item.networkType   = (_field('f-networkType') as HTMLInputElement).value   || '';
  }

  // Single pass over all effective fields (base + protocol/class/subclass/network-type).
  for (const f of getEffectiveFields(type, item)) {
    // f.type is widened to string on purpose — see the matching comment in
    // utils.js's calcCompleteness(): 'assign-type'/'assign-id' aren't
    // produced by any current entity-config.js field def, but this branch
    // (along with form.js/detail.js) is kept defensive rather than deleted.
    const fType = f.type as string;
    if (fType === 'assign-type') {
      item.assignedToType = _field('f-assign-type')?.value || '';
    } else if (fType === 'assign-id') {
      item.assignedToId = _field('f-assign-id')?.value || '';
    } else {
      const el2 = _field(`f-${f.key}`);
      if (el2) item[f.key] = f.type === 'ref' ? (el2.value || '') : el2.value.trim();
    }
  }

  dropOtherTypeFields(type, item);   // e.g. Ethernet settings on a network now ControlNet

  // Switch/Router tables are state-driven, not form fields.
  if (type === 'assets') {
    const showTables = isSwitchAsset(item.assetClass, item.assetSubclass);
    if (showTables) {
      item.switchNetworks = state.formSwitchNetworks.filter(r => r.networkId);
      item.switchPorts    = state.formSwitchPorts.filter(r => r.portName || r.networkId || r.assetId);
    }
  }

  // Network ports table is state-driven, not a form field. Persist it and clear
  // the legacy scalar fields it replaces (mirrors the PLC slot migration).
  if (type === 'assets' && ASSET_CLASS_NETWORK_PORTS.has(item.assetClass)) {
    item.networkPorts = state.formAssetNetworkPorts.map(p => ({ ...p }));
    LEGACY_ASSET_NETWORK_KEYS.forEach(k => delete item[k]);
  }

  if (type === 'assets') {
    const ipError = validateUniqueIp(item, state.cache.assets || []);
    if (ipError) { showToast(ipError, 'error'); return; }
  }
  const ruleError = validateNetworkRules(type, item, state.cache.assets || []);
  if (ruleError) { showToast(ruleError.message, 'error'); _field(`f-${ruleError.fieldKey}`)?.focus(); return; }

  const nameError = validateUniqueName(type, item);
  if (nameError) { showToast(nameError, 'error'); _field('f-name')?.focus(); return; }

  const missingField = validateRequiredFields(type, item);
  if (missingField) { showToast(`${missingField.label} is required`, 'error'); _field(`f-${missingField.key}`)?.focus(); return; }

  // Bytes were stored by the picker (saveNewMedia); the record holds refs only.
  item.images = toMediaRefs(state.formImages);
  if (cfg.requiredPhotoSlots) {
    const namedPhotos: Record<string, MediaRef[]> = {};
    for (const [slot, items] of Object.entries(state.formNamedPhotos)) {
      namedPhotos[slot] = toMediaRefs(items);
    }
    item.namedPhotos = namedPhotos;
  }
  for (const t of itemTables(type, item))
    item[t.key] = (state.formItemTables[t.key] || []).filter(r => r.terminal || r.label);

  // Ensure preset fields are set if not captured from DOM (e.g. fields not yet rendered)
  if (state.formPreset && !state.formId) {
    // A preset can carry only `extra` (see openSheet's network-port preset).
    if (state.formPreset.field && !item[state.formPreset.field]) item[state.formPreset.field] = state.formPreset.value;
    for (const [k, v] of Object.entries(state.formPreset.extra || {})) {
      if (!item[k]) item[k] = v;
    }
  }

  const isNew = !state.formId;
  const saved = await upsert(type, item);

  // When a panel's area changes, propagate the new areaId to every asset assigned to that panel
  // so assets always reflect the area of their containing panel.
  if (type === 'panels' && oldPanelAreaId !== undefined && saved.areaId !== oldPanelAreaId) {
    await cascadePanelAreaToAssets(saved.id as string, saved.areaId);
  }

  closeSheet();
  showToast(`${cfg.label} saved`, 'success');
  // A new record (e.g. "+ Add" from a parent's panel) is shown where the user is looking.
  await refreshViews({ type, id: saved.id as string }, { reveal: isNew });
}

/* ============================================================
   DELETE
   ============================================================ */

/**
 * Confirms and deletes an entity, cascading to child records defined in ENTITY[type].getChildren.
 * @param type - Entity store name
 * @param id   - Entity id
 * @param name - Display name for the confirm dialog
 */
export async function deleteItem(type: EntityType, id: string, name: string): Promise<void> {
  // Linked-only children (a network's devices — see linkOnly in entity-config)
  // are disconnected, never deleted. Say so in the one confirm dialog, counted
  // with the same countFn as the list card, rather than asking a second question
  // whose "Delete" sits where the first dialog's did (NET-05).
  const linkedDesc = _getChildren(type)
    .filter(rel => rel.linkOnly)
    .map(rel => ({ rel, n: rel.countFn ? rel.countFn((state.cache[rel.store] || []) as AssetChildLookup[], id) : (state.cache[rel.store] || []).filter(i => i[rel.field] === id).length }))
    .filter(({ n }) => n > 0)
    .map(({ rel, n }) => `${n} ${rel.label.toLowerCase()}`)
    .join(', ');
  const msg = `Delete "${name}"? `
    + (linkedDesc ? `Its ${linkedDesc} will be disconnected, not deleted. ` : '')
    + 'This cannot be undone.';
  const ok = await confirm('Delete ' + ENTITY[type].label, msg, { yesLabel: 'Delete' });
  if (!ok) return;

  // Collect owned children from cache (linked-only ones are just unlinked below)
  const childRels: Array<{ label: string, store: EntityType, field: string, countFn?: (all: AssetChildLookup[], id: string) => number, items: DbRecord[] }> = [];
  for (const rel of _getChildren(type)) {
    if (rel.linkOnly) continue;
    let items = (state.cache[rel.store] || []).filter(i => i[rel.field] === id);
    // rel.filter isn't part of EntityConfig['getChildren']'s current typedef — like
    // the 'assign-type'/'assign-id' field-type check in saveEntityForm(), no current
    // entity-config.js entry sets it, but the check is kept defensive via a cast
    // rather than widening the typedef for a field nothing currently uses.
    const relFilter = (rel as any).filter;
    if (relFilter) items = items.filter(relFilter);
    if (items.length > 0) childRels.push({ ...rel, items });
  }

  let deleteChildren = false;
  if (childRels.length > 0) {
    const desc = childRels.map(r => `${r.items.length} ${r.label.toLowerCase()}`).join(', ');
    deleteChildren = await confirm(
      'Delete associated items?',
      `"${name}" has ${desc}. Delete them too?`,
      { yesLabel: 'Delete', noLabel: 'Keep' }
    );
  }

  // Let any pending/in-flight detail-panel write land first — otherwise an
  // autosave that read this record before the delete could write it back.
  await flushPendingAutosave();

  const deleted = new Set<string>([id]);
  await remove(type, id);

  if (deleteChildren) {
    for (const rel of childRels) {
      for (const item of rel.items) {
        await cascadeDeleteItem(rel.store, item.id as string, deleted);
      }
    }
  }
  // Kept children are unlinked here too: every reference to a deleted record,
  // anywhere (scalar refs, network ports, switch VLANs/ports, PLC power bus),
  // plus its undo-history entries, is removed — not just the child relation.
  await scrubReferencesTo(deleted);

  await leaveDeletedDetail(deleted);
  showToast(`${ENTITY[type].label} deleted`);
  await refreshViews();
}

export async function cascadeDeleteItem(type: EntityType, id: string, deleted?: Set<string>): Promise<void> {
  for (const rel of _getChildren(type)) {
    if (rel.linkOnly) continue;  // never owned: unlinked by scrubReferencesTo, not deleted
    let children = (state.cache[rel.store] || []).filter(i => i[rel.field] === id);
    const relFilter = (rel as any).filter;
    if (relFilter) children = children.filter(relFilter);
    for (const child of children) {
      await cascadeDeleteItem(rel.store, child.id as string, deleted);
    }
  }
  await remove(type, id);
  deleted?.add(id);
}

/**
 * Removes every reference to the given (already-deleted) record ids from all
 * entity records (see stripDeletedRefs in js/integrity.ts) and drops their
 * undo-history entries. Reads current records via freshRecords() (cache-backed,
 * re-read whenever a store has been written).
 */
export async function scrubReferencesTo(deleted: Set<string>): Promise<void> {
  if (!deleted.size) return;
  for (const store of ENTITY_STORES) {
    for (const rec of await freshRecords(store)) {
      const cleaned = stripDeletedRefs(rec, deleted);
      if (cleaned) await upsert(store, cleaned);
    }
  }
  const kept = state.editHistory.filter(h => !deleted.has(h.id));
  if (kept.length !== state.editHistory.length) {
    state.editHistory = kept;
    await setSetting('editHistory', kept);
    refreshHistoryUi();
  }
}

/**
 * Keeps every asset in a panel in that panel's area (the app's rule — assets
 * always reflect their containing panel's area). Called whenever a panel's
 * areaId changes: sheet form save, detail-panel autosave and undo. Returns
 * the assets it rewrote.
 */
export async function cascadePanelAreaToAssets(panelId: string, areaId: string | undefined): Promise<DbRecord[]> {
  const target = areaId || '';
  const moved = (await freshRecords('assets')).filter(a => a.panelId === panelId && (a.areaId || '') !== target);
  const saved: DbRecord[] = [];
  for (const a of moved) saved.push(await upsert('assets', { ...a, areaId: target }));
  return saved;
}

/**
 * Discards whatever the user has open — the detail panel's pending edit and
 * any open sheet form — without saving. Used right before the whole database
 * is replaced or cleared, so nothing in flight can write into the new data.
 */
/** Deletes the given media rows that no record or checklist item points at any more. */
async function dropMediaNoLongerReferenced(candidateIds: string[]): Promise<void> {
  if (!candidateIds.length) return;
  try {
    const referenced = await collectReferencedMediaIds();
    await removeMany('media', candidateIds.filter(id => !referenced.has(id)));
  } catch (err) {
    console.warn('Media cleanup after import failed (collectOrphanMedia will retry):', err);
  }
}

function _abandonOpenEdits(): void {
  resetAutosaveSession();
  if (state.detailType) _closeDetailImmediate();
  if (state.formType) closeSheet();
}

/* ============================================================
   CLEAR ALL DATA
   ============================================================ */

export async function clearAllData(): Promise<void> {
  const ok = await confirm(
    'Clear All Data',
    'This will permanently delete all areas, panels, equipment, and media. This cannot be undone.',
    { yesLabel: 'Clear All' }
  );
  if (!ok) return;
  _abandonOpenEdits();
  // One transaction: every store (photos included) empties together, or none does.
  await replaceStores([...ENTITY_STORES, 'settings', 'media'], {});
  revokeAllMediaUrls();
  await loadEditHistory(); // settings were cleared — drop the in-memory undo history too
  refreshHistoryUi();
  showToast('All data cleared', 'success');
  await refreshViews();
}

/* ============================================================
   DUPLICATE
   ============================================================ */

/**
 * Strips system-generated and media fields before duplication.
 * upsert() then assigns a fresh id, createdAt, and updatedAt.
 */
export function _stripMediaAndSystemFields(entity: Record<string, any>, overrides: Record<string, any> = {}): Record<string, any> {
  const { id: _id, createdAt: _c, updatedAt: _u, images: _img, namedPhotos: _np, ...rest } = entity;
  return { ...rest, ...overrides };
}

/** One checkbox row in showChecklistDialog(). `value` is what the dialog resolves with when the row is ticked. */
export interface ChecklistDialogItem<T> {
  value: T,
  label: string,
  /** Small muted second line, e.g. the record's parent ("Area 1 / Panel 3"). */
  subtitle?: string,
  /** Coloured type chip shown before the label. */
  badge?: { text: string, className: string },
  checked?: boolean,
}

/** Options for showChecklistDialog(). */
export interface ChecklistDialogOptions<T> {
  title: string,
  message: string,
  /** Row sections; `title` adds a section heading. Empty sections are skipped. */
  groups: Array<{ title?: string, items: ChecklistDialogItem<T>[] }>,
  okLabel?: string,
  /** Disable the OK button while nothing is ticked. */
  requireSelection?: boolean,
  /** Live summary line under the list, recomputed (as plain text) on every change. */
  summarize?: (selected: T[]) => string,
}

/**
 * Scrollable checkbox dialog shared by "Duplicate panel" (choose children)
 * and "JSON — Selected items" export (choose what to export). Appended to
 * #app (position:relative) so the absolute overlay covers the full viewport.
 * All labels are HTML-escaped, since they are user-entered record names.
 * @returns The `value` of each ticked row in display order, or null if cancelled.
 */
export function showChecklistDialog<T>(opts: ChecklistDialogOptions<T>): Promise<T[] | null> {
  const groups = opts.groups.filter(g => g.items.length);
  const items = groups.flatMap(g => g.items); // flat index ↔ checkbox value
  let index = 0;
  const rowHtml = (item: ChecklistDialogItem<T>) => `
    <label class="child-selector-item">
      <input type="checkbox" value="${index++}"${item.checked ? ' checked' : ''}>
      ${item.badge ? `<span class="badge ${esc(item.badge.className)}">${esc(item.badge.text)}</span>` : ''}
      <span class="child-selector-item-text">
        <span>${esc(item.label)}</span>
        ${item.subtitle ? `<span class="child-selector-item-sub">${esc(item.subtitle)}</span>` : ''}
      </span>
    </label>`;

  return new Promise(resolve => {
    const backdrop = document.createElement('div');
    backdrop.className = 'confirm-backdrop open';
    backdrop.innerHTML = `
      <div class="confirm-box confirm-box--wide">
        <div class="confirm-title">${esc(opts.title)}</div>
        <div class="confirm-msg">${esc(opts.message)}</div>
        <div class="child-selector-list">
          ${groups.map(g => `
            ${g.title ? `<div class="child-selector-group-title">${esc(g.title)}</div>` : ''}
            ${g.items.map(rowHtml).join('')}
          `).join('')}
        </div>
        ${opts.summarize ? '<div class="child-selector-summary"></div>' : ''}
        <div class="confirm-actions">
          <button class="btn btn-outline" data-action="cancel">Cancel</button>
          <button class="btn btn-primary"  data-action="ok">${esc(opts.okLabel ?? 'Continue')}</button>
        </div>
      </div>`;
    ($('app') as HTMLElement).appendChild(backdrop);

    const okBtn = backdrop.querySelector('[data-action=ok]') as HTMLButtonElement;
    const selected = () => [...backdrop.querySelectorAll('input[type=checkbox]:checked')]
      .map(cb => items[parseInt((cb as HTMLInputElement).value)].value);
    // Keep the summary line and the OK button's enabled state in step with the ticks.
    const refresh = () => {
      const chosen = selected();
      if (opts.requireSelection) okBtn.disabled = chosen.length === 0;
      const summary = backdrop.querySelector('.child-selector-summary');
      if (summary && opts.summarize) summary.textContent = opts.summarize(chosen);
    };
    backdrop.addEventListener('change', refresh);
    refresh();

    const cleanup = () => ($('app') as HTMLElement).removeChild(backdrop);
    (backdrop.querySelector('[data-action=cancel]') as HTMLElement).addEventListener('click', () => { cleanup(); resolve(null); });
    okBtn.addEventListener('click', () => { const chosen = selected(); cleanup(); resolve(chosen); });
  });
}

/**
 * Shows the "Duplicate panel" child checklist (all ticked) on showChecklistDialog().
 * @returns The selected subset of `children`, or null if the user cancels.
 */
export function showChildSelector(children: Record<string, any>[]): Promise<Record<string, any>[] | null> {
  const BADGE: Record<string, string> = { power: 'badge-power', safety: 'badge-safety', assets: 'badge-asset' };
  return showChecklistDialog({
    title: 'Select items to duplicate',
    message: 'Uncheck any items to omit from the new panel:',
    groups: [{
      items: children.map(c => ({ value: c, label: c.name, badge: { text: c.typeLabel, className: BADGE[c._store] || '' }, checked: true })),
    }],
  });
}

export function uniqueCopyName(store: EntityType, baseName: string, suffix: string = 'copy'): string {
  const existing = new Set((state.cache[store] || []).map(i => i.name));
  const candidate = `${baseName} (${suffix})`;
  if (!existing.has(candidate)) return candidate;
  let n = 2;
  while (existing.has(`${baseName} (${suffix} ${n})`)) n++;
  return `${baseName} (${suffix} ${n})`;
}

export async function duplicateItem(type: EntityType, id: string): Promise<void> {
  await refreshAll();
  const original = state.refs[type]?.[id];
  if (!original) return;

  const cfg = ENTITY[type];

  // Step 1: get a name for the new item
  const newName = await promptInput(
    `Duplicate ${cfg.label}`,
    `Enter a name for the new ${cfg.label.toLowerCase()}:`,
    uniqueCopyName(type, original.name)
  );
  if (newName === null) return;

  // Step 2: for panels, let the user select which children to include
  let selectedChildren: Record<string, any>[] = [];
  if (type === 'panels') {
    const childDefs = [
      { store: 'power',  field: 'panelId', typeLabel: 'Power'  },
      { store: 'safety', field: 'panelId', typeLabel: 'Safety' },
      { store: 'assets', field: 'panelId', typeLabel: 'Asset'  },
    ] as const;
    const allChildren = childDefs.flatMap(def =>
      (state.cache[def.store] || [])
        .filter(item => item[def.field] === id)
        .map(item => ({ ...item, _store: def.store, _field: def.field, typeLabel: def.typeLabel }))
    );
    if (allChildren.length > 0) {
      const chosen = await showChildSelector(allChildren);
      if (chosen === null) return; // cancelled — abort before saving the panel
      selectedChildren = chosen;
    }
  }

  // Step 3: save the duplicated panel/item (no media; an asset copy also gets no
  // IP addresses, which must stay unique — NET-09)
  const copy = _stripMediaAndSystemFields(original, { name: newName });
  const saved = await upsert(type, type === 'assets' ? withoutIpAddresses(copy) : copy);

  // Step 4: for each selected child, prompt for a name then save
  for (const child of selectedChildren) {
    const childName = await promptInput(
      `Duplicate ${child.typeLabel}`,
      `Enter a name for the copy of "${child.name}":`,
      uniqueCopyName(child._store, child.name)
    );
    if (childName === null) continue; // user skipped this child
    await upsert(child._store, _stripMediaAndSystemFields(child, {
      name:           childName,
      [child._field]: saved.id,
      areaId:         saved.areaId || child.areaId || '',
    }));
  }

  showToast(`${cfg.label} duplicated`, 'success');
  await refreshViews();
  await openDetail(type, saved.id as string);
}

/* ============================================================
   EXPORT OPTIONS DIALOG
   ============================================================ */

export async function showExportOptions(): Promise<void> {
  const modal = document.createElement('div');
  modal.className = 'export-options-modal';
  modal.innerHTML = `
    <div class="export-options-backdrop">
      <div class="export-options-content">
        <h3>Export Data</h3>
        <p>Choose export format:</p>
        <div class="export-options">
          <button class="export-option" data-format="json">
            <div class="export-option-icon">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14,2 14,8 20,8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10,9 9,9 8,9"/></svg>
            </div>
            <div class="export-option-text">
              <div class="export-option-title">JSON</div>
              <div class="export-option-desc">Complete data in JSON format</div>
            </div>
          </button>
          <button class="export-option" data-format="json-scoped">
            <div class="export-option-icon">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
            </div>
            <div class="export-option-text">
              <div class="export-option-title">JSON — Selected items</div>
              <div class="export-option-desc">Chosen areas, panels or assets plus everything they link to — for importing into another install</div>
            </div>
          </button>
          <button class="export-option" data-format="zip">
            <div class="export-option-icon">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            </div>
            <div class="export-option-text">
              <div class="export-option-title">ZIP</div>
              <div class="export-option-desc">Organized folders with photos</div>
            </div>
          </button>
          <button class="export-option" data-format="excel">
            <div class="export-option-icon">
              <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14,2 14,8 20,8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="8" y2="9"/></svg>
            </div>
            <div class="export-option-text">
              <div class="export-option-title">Excel</div>
              <div class="export-option-desc">Export as .xlsx — one sheet per asset class, importable for offline edits</div>
            </div>
          </button>
        </div>
        <div class="export-options-actions">
          <button class="btn btn-outline" id="export-cancel">Cancel</button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  modal.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement;
    const option = target.closest('.export-option') as HTMLButtonElement | null;
    const cancelBtn = target.closest('#export-cancel');
    const backdrop = target.classList.contains('export-options-backdrop');

    if (option && !option.disabled) {
      const format = option.dataset.format;
      modal.remove();

      if (format === 'json') {
        await exportData();
      } else if (format === 'json-scoped') {
        const roots = await showExportScopePicker();
        if (roots) await exportData(roots);
      } else if (format === 'zip') {
        await exportToZip();
      } else if (format === 'excel') {
        await exportExcel();
      }
    } else if (cancelBtn || backdrop) {
      modal.remove();
    }
  });
}

/* ============================================================
   IMPORT / EXPORT WRAPPERS
   ============================================================ */

/**
 * Stores an imported record's photos and returns the record pointing at them.
 * Each embedded photo is stored as a new `media` row (with a regenerated
 * thumbnail) and replaced by its MediaRef. Embedded photos are base64 data URLs,
 * or lazy entries from json-export-reader.ts, which are decoded here one at a
 * time. The JSON export format is written by json-format.ts buildJsonExportBlob.
 * Unreadable or empty data becomes a `damaged` ref (kept visible, restorable);
 * refs from another device's database can't resolve here and are kept as damaged;
 * anything else is dropped. Must run before the record itself is written.
 */
export async function _deserializeEntityMedia(
  entity: Record<string, any>,
  onPhoto?: (damaged: boolean) => void,
): Promise<Record<string, any>> {
  return mapEntityMediaAsync(entity, async (entry: StoredMediaEntry) => {
    const kind = classifyMediaEntry(entry);
    if (kind === 'invalid') return null;
    if (kind === 'ref') return isMediaRef(entry) ? { ...toMediaRef(entry), damaged: true as const } : null;
    const item = await importInlineMedia(entry as Exclude<StoredMediaEntry, MediaRef>);
    onPhoto?.(Boolean(item.missing));
    return toMediaRef(item);
  });
}

/** Every entity record, by store, read from IndexedDB (the export's source of truth). */
async function loadEntityRecords(): Promise<ScopeSource> {
  const source = {} as ScopeSource;
  for (const store of ENTITY_STORES) source[store] = await getAll(store);
  return source;
}

/**
 * Download name for a JSON export: "<plant>-export-<date>.json", or for a
 * "Selected items" export "<plant>-<first root>[-and-N-more]-export-<date>.json".
 * Passed through sanitizeFilename(), the same rule the ZIP export uses.
 */
async function jsonExportFilename(roots?: JsonExportRoot[]): Promise<string> {
  const plant = (await getSetting('plantName')) || 'plant';
  const date = new Date().toISOString().slice(0, 10);
  const subject = roots?.length
    ? `-${roots[0].name || roots[0].store}${roots.length > 1 ? `-and-${roots.length - 1}-more` : ''}`
    : '';
  return sanitizeFilename(`${plant}${subject}-export-${date}.json`);
}

/**
 * JSON export of the whole plant or, given `roots`, a "Selected items" subset
 * (the roots plus everything they contain and link to; see export-scope.ts).
 * The file is the v1 JSON format written by buildJsonExportBlob(), which streams
 * photos in small chunks so large plants don't exhaust a phone's memory.
 *
 * A scoped file:
 *   - carries no `settings`: the checklist and plant name belong to this plant
 *     and shouldn't merge into another one;
 *   - is tagged with `scope`, so the importer only offers Merge for it
 *     (see processImportFile()).
 *
 * Side effects: may show the large-export prompt; shows the progress modal while
 * encoding; hands the file to deliverExport() (download or iOS share sheet);
 * toasts the outcome, including the real error message on failure.
 *
 * @param roots - Records ticked in showExportScopePicker(); omit for a full export.
 */
export async function exportData(roots?: ExportRoot[]): Promise<void> {
  try {
    const source = await loadEntityRecords();
    const scope = roots?.length ? collectExportScope(roots, source) : null;
    const data: JsonExportData = scope ? { ...scope.data } : { ...source, settings: await getAll('settings') };

    // Size and count everything with media (entity records + checklist items) up front.
    const mediaRecords: MediaFields[] = [];
    forEachMediaRecord(data, record => mediaRecords.push(record));
    if (!(await confirmLargeExport(estimateMediaBytes(mediaRecords), 'JSON'))) return;
    const totalPhotos = mediaRecords.reduce((n, record) => n + collectEntityMedia(record).length, 0);

    showExportProgress('Encoding photos...');
    updateProgress(0, totalPhotos, null, 'photos'); // set the count line's unit before the first photo
    let done = 0;

    // Name each root for the file's `scope` tag and filename; roots deleted since being picked are dropped.
    const scopeRoots: JsonExportRoot[] | undefined = scope ? (roots ?? []).flatMap(({ store, id }) => {
      const record = source[store].find(r => r.id === id);
      return record ? [{ store, id, name: String(record.name ?? '') }] : [];
    }) : undefined;

    const { blob, missing } = await buildJsonExportBlob(
      data,
      scopeRoots ? { scope: { roots: scopeRoots } } : {},
      () => updateProgress(++done, totalPhotos, 'Encoding photos...', 'photos'),
    );

    if (await deliverExport(blob, await jsonExportFilename(scopeRoots))) {
      showToast(missing
        ? `Data exported — ${missing} unavailable photo(s) could not be included`
        : 'Data exported successfully', 'success');
    }
  } catch (err) {
    console.error('Export failed:', err);
    hideExportProgress();
    showToast('Export failed: ' + errorMessage(err), 'error');
  }
}

/**
 * "JSON — Selected items": lets the user tick any Areas, Panels, Power,
 * Safety Circuits, Networks or Assets to export. A live summary under the
 * list shows what the export will actually contain, because ticking one panel
 * also brings in everything inside it and every record it links to
 * (collectExportScope()).
 *
 * Reads records from state.cache (refreshed first), which also gives each
 * row's subtitle (its parent area/panel) through ENTITY[store].getSubtitle.
 * @returns The ticked records as export roots, or null if cancelled.
 */
export async function showExportScopePicker(): Promise<ExportRoot[] | null> {
  await refreshAll();
  const source = Object.fromEntries(ENTITY_STORES.map(store => [store, state.cache[store] || []])) as ScopeSource;
  const collect = createExportScopeCollector(source); // indexes once; reused on every tick

  return showChecklistDialog<ExportRoot>({
    title: 'Export selected items',
    message: 'Tick what to export. Everything inside each choice, plus every record it links to ' +
      '(networks, power, connected devices, its parent panel and area), is included automatically.',
    groups: ENTITY_STORES.map(store => ({
      title: ENTITY[store].plural,
      items: source[store].map(record => ({
        value: { store, id: record.id as string },
        label: record.name || `Unnamed ${ENTITY[store].label}`,
        subtitle: ENTITY[store].getSubtitle(record, state.refs) || undefined,
      })),
    })),
    okLabel: 'Export',
    requireSelection: true,
    summarize: chosen => {
      if (!chosen.length) return 'Nothing selected yet.';
      const scope = collect(chosen);
      const bytes = estimateMediaBytes(Object.values(scope.data).flat());
      return `${scope.total} record${scope.total === 1 ? '' : 's'} (${scope.related} related) · ` +
        (bytes ? `about ${formatBytes(bytes)} of photos` : 'no photos');
    },
  });
}

export function importData(): void {
  ($('import-file-input') as HTMLElement).click();
}

export async function processImportFile(file: File): Promise<void> {
  // Route .xlsx files to the Excel merge importer
  if (file.name.toLowerCase().endsWith('.xlsx')) {
    await processXlsxImport(file);
    return;
  }

  try {
    // Reads and validates the WHOLE file before anything below can run. Replace
    // All depends on this: a bad or truncated file must be rejected before
    // clearStore() wipes the current data. Photos stay in the file as lazy
    // entries and are decoded one at a time as they are stored.
    const payload = await openJsonExportFile(file, 'Importing Data');
    if (!payload) return; // not a usable export; the reason has been shown

    // A "Selected items" file holds only part of a plant. Replace All would
    // delete everything else here, so Merge is the only option. (mergeJsonImport
    // still asks before writing.)
    if (payload.scope) {
      await mergeJsonImport(payload);
      return;
    }

    const choice = await confirmThreeWay(
      'Import data',
      'Merge will add new records and let you resolve any name/ID matches with existing data. Replace All will permanently delete all current data first.',
      { cancelLabel: 'Cancel', midLabel: 'Merge', midClass: 'btn-primary', yesLabel: 'Replace All', yesClass: 'btn-danger' }
    );
    if (choice === 'cancel') return;

    if (choice === 'mid') {
      if (state.detailType) await flushPendingAutosave();
      await mergeJsonImport(payload);
      return;
    }

    // Build the full replacement first; no existing record is touched until it's
    // ready. Photo bytes do go into the insert-only media store while decoding
    // (that alters nothing already there); media rows that existed before are
    // remembered so the ones the imported data no longer uses can be dropped
    // after the swap. If the import fails, its new rows are orphans that
    // collectOrphanMedia() reclaims later.
    const allStores = [...ENTITY_STORES, 'settings'] as const;
    const replacement: Partial<Record<typeof allStores[number], DbRecord[]>> = {};
    let skipped = 0;
    const priorMediaIds = await getAllKeys('media');
    // Photos are decoded (for thumbnails) and stored one at a time — show progress.
    // forEachMediaRecord covers entity rows and the checklist items inside settings.
    let totalPhotos = 0;
    forEachMediaRecord(payload.data, record => { totalPhotos += countInlineEntries(record); });
    const progress = { done: 0, damaged: 0 };
    const onPhoto = (damaged: boolean) => {
      progress.done++;
      if (damaged) progress.damaged++;
      updateProgress(progress.done, totalPhotos, 'Importing photos...', 'photos');
    };
    if (totalPhotos) showExportProgress('Importing photos...', 'Importing Data');
    for (const name of allStores) {
      const items = payload.data[name];
      if (!Array.isArray(items)) continue;
      replacement[name] = [];
      for (const item of items) {
        try {
          // Stores each media-bearing record's photos (the row itself, or each
          // checklist item inside the checklist setting) before queuing the row.
          const toStore = await mapRowMediaRecords(name, item, record => _deserializeEntityMedia(record, onPhoto));
          replacement[name].push(toStore);
        } catch (e) {
          skipped++;
          console.warn(`JSON import: skipped ${name} item ${item?.id}:`, e);
        }
      }
    }
    hideExportProgress();

    // The user chose to replace everything: abandon open edits (an edit pending
    // in the detail panel would otherwise autosave over the imported data), then
    // swap all stores in one transaction — all of it lands, or none of it.
    _abandonOpenEdits();
    const result = await replaceStores([...allStores], replacement);
    skipped += result.skipped;
    await dropMediaNoLongerReferenced(priorMediaIds);
    await loadEditHistory(); // the undo history now comes from the imported settings
    refreshHistoryUi();

    const notes: string[] = [];
    if (skipped) notes.push(`${skipped} record${skipped > 1 ? 's' : ''} skipped`);
    if (progress.damaged) notes.push(`${progress.damaged} photo(s) in the file were unreadable`);
    showToast(notes.length ? `Data imported — ${notes.join('; ')}` : 'Data imported successfully', notes.length ? 'error' : 'success');
    await refreshViews();
  } catch (err) {
    console.error('Import failed:', err);
    showToast('Import failed: ' + errorMessage(err), 'error');
  }
}
