/* ============================================================
   ENTITY CONFIGURATION
   Single source of truth for all entity schemas, field
   definitions, and shared field/icon constants.
   ============================================================ */

/**
 * The six entity types that have their own schema, form, and detail view.
 * Distinct from db.js's StoreName (which also covers the 'settings' and
 * 'partsLibrary' raw IndexedDB stores that have no ENTITY entry).
 */
export type EntityType = 'areas' | 'panels' | 'power' | 'safety' | 'networks' | 'assets';

/**
 * One field's config in the field-schema DSL that drives form rendering,
 * detail rendering, XLSX export/import column mapping, and completeness
 * scoring. This is a first-draft typing of the discriminated-union shape
 * the TypeScript migration plan calls for (see the migration plan's
 * entity-config.ts typing strategy) — real union-typed field arrays and
 * entity records are Phase 2 work; this only types the schema-of-schema
 * itself, ahead of that harder derived-type work, to catch field-def typos
 * now.
 */
export interface FieldDefBase {
  key: string;
  label: string;
  required?: boolean;
  section?: string;
  filterChip?: boolean;
}
export type ScalarFieldDef = FieldDefBase & { type: 'text' | 'textarea' };
export type EnumFieldDef = FieldDefBase & { type: 'enum', options: readonly string[], enumFilterChip?: boolean };
export type RefFieldDef = FieldDefBase & { type: 'ref', refStore: EntityType };
export type FieldDef = ScalarFieldDef | EnumFieldDef | RefFieldDef;

export interface ItemTableDef {
  key: string;
  label: string;
  placeholder1?: string;
  placeholder2?: string;
}

/**
 * Minimal shape of an Asset record as read by getChildren[].countFn's
 * PLC-cross-reference lookups (Power/Safety Circuit/Network children counting
 * assets wired via a PLC slot's powerBus/networkPorts, not just the asset's
 * own top-level ref fields). Not the full Asset record shape — real per-field
 * typing for assets is deferred to the entity-config.ts union-type work the
 * TypeScript migration plan describes.
 */
export interface AssetChildLookup {
  assetClass?: string;
  powerId?: string;
  safetyId?: string;
  networkId?: string;
  switchNetworks?: Array<{ networkId?: string }>;
  networkPorts?: Array<{ networkId?: string }>;
  slots?: Array<{
    cardType?: string;
    powerBus?: Array<{ type?: string, refId?: string }>;
    networkId?: string;  // legacy, pre-networkPorts card link (see assetUsesNetwork)
    networkPorts?: Array<{ networkId?: string }>;
  }>;
}

/**
 * The per-entity-type config object. `fields` plus the various conditional
 * lookup tables (protocolFields, classFields, cardTypeFields, etc.) together
 * form the "schema of schema" the form/detail renderers, XLSX export/import,
 * and getEffectiveFields() (utils.js) all read generically.
 */
export interface EntityConfig {
  label: string;
  plural: string;
  store: EntityType;
  color: string;
  bgColor: string;
  badgeClass: string;
  noImages?: boolean;
  requiredPhotoSlots?: string[];
  itemTables?: ItemTableDef[];
  fields: readonly FieldDef[];
  getSubtitle: (item: any, refs?: any) => string;
  getChildren: {
    label: string, store: EntityType, field: string,
    countFn?: (all: AssetChildLookup[], id: string) => number,
    // Children are only linked to the parent, not owned by it: deleting the
    // parent unlinks them and never offers to delete them (networks).
    linkOnly?: boolean,
  }[];
  protocolFields?: Record<string, readonly FieldDef[]>;
  networkTypeFields?: Record<string, readonly FieldDef[]>;
  cardTypeFields?: Record<string, readonly FieldDef[]>;
  classFields?: Record<string, readonly FieldDef[]>;
  classItemTables?: Record<string, ItemTableDef[]>;
  classSubdataKeys?: Record<string, string[]>;
  subclassChildren?: Record<string, any>;
  classSubclasses?: Record<string, string[]>;
  subclassFields?: Record<string, readonly FieldDef[]>;
}

/* ---- FORM TYPE SENTINELS ----
   state.formType / state.detailType hold either one of these sentinel
   values (for the app's non-entity "special" forms) or an ENTITY store-name
   key (e.g. 'assets', 'panels') for a normal entity form/detail. Centralizing
   the sentinels here means every comparison site references the same
   constant instead of repeating the raw string, so a typo becomes an
   immediate ReferenceError instead of a silently-mismatched comparison that
   falls through to the default entity-form/detail path. */
export const FORM_TYPE = {
  PICKER:    '__picker__',
  PLC_SLOT:  '__plc_slot__',
  PLANT:     '__plant__',
  PARTS_LIB: '__parts_lib__',
} as const;

export type FormType = EntityType | typeof FORM_TYPE[keyof typeof FORM_TYPE];

/* ---- PARTS LIBRARY CONSTANTS ---- */
export const PART_IO_TYPES      = ['Input', 'Output', 'Combo', 'N/A'];
export const PART_SIGNAL_RANGES = ['4-20mA', '0-20mA', '0-10V', '1-5V', 'RTD', 'Thermocouple', 'Other'];
export const PART_PLATFORMS     = ['1769', '1768', '5069', '1756', '1734', 'Other'];
export const PART_ISOLATION     = ['Non-isolated', 'Isolated', 'Individually-isolated', 'N/A'];
export const PART_CARD_TYPES    = ['Controller', 'Analog', 'Digital', 'Communication', 'Specialty', 'Motion'];

/* ---- SHARED FIELD ARRAYS ---- */
export const PHYS_SIZE_FIELDS: readonly FieldDef[] = [
  { key: 'physH', label: 'Height (in)', type: 'text', section: 'Physical Sizing' },
  { key: 'physW', label: 'Width (in)',  type: 'text', section: 'Physical Sizing' },
  { key: 'physD', label: 'Depth (in)', type: 'text', section: 'Physical Sizing' },
];
export const CLEARANCE_FIELDS: readonly FieldDef[] = [
  { key: 'clrTop',    label: 'Top (in)',    type: 'text', section: 'Clearance' },
  { key: 'clrBottom', label: 'Bottom (in)', type: 'text', section: 'Clearance' },
  { key: 'clrFront',  label: 'Front (in)',  type: 'text', section: 'Clearance' },
  { key: 'clrBack',   label: 'Back (in)',   type: 'text', section: 'Clearance' },
  { key: 'clrLeft',   label: 'Left (in)',   type: 'text', section: 'Clearance' },
  { key: 'clrRight',  label: 'Right (in)',  type: 'text', section: 'Clearance' },
];

export const SERIAL_FIELDS: readonly FieldDef[] = [
  { key: 'protocol', label: 'Protocol',   type: 'enum', options: ['RS232','RS422','RS485','Modbus RTU','Other'], required: true },
  { key: 'baudRate', label: 'Baud Rate', type: 'enum', section: 'Serial Configuration',
    options: ['1200','2400','4800','9600','19200','38400','57600','115200'] },
  { key: 'dataBits', label: 'Data Bits', type: 'enum', section: 'Serial Configuration', options: ['7','8'] },
  { key: 'parity',   label: 'Parity',    type: 'enum', section: 'Serial Configuration', options: ['None','Even','Odd'] },
  { key: 'stopBits', label: 'Stop Bits', type: 'enum', section: 'Serial Configuration', options: ['1','2'] },
];

// Keys of this object are the exhaustive set of valid PLC rack-card types —
// the "Card Type" dropdown in renderSlotForm() (renderers/form.js) is built
// from Object.keys(PLC_CARD_TYPE_FIELDS) rather than its own separate list,
// so adding a card type here is sufficient to make it selectable; there is
// no second place that also needs updating.
export const PLC_CARD_TYPE_FIELDS: Record<string, readonly FieldDef[]> = {
  // Network connectivity for Controller/Communication is handled per-port via
  // networkPorts[]. Card-level networkId and address fields have been removed.
  Controller:    [],
  Communication: [],
  Analog:        [{ key: 'ioPointCount', label: 'IO Point Count', type: 'text' }],
  Digital:       [{ key: 'ioPointCount', label: 'IO Point Count', type: 'text' },
                  { key: 'voltageLevel', label: 'Voltage',  type: 'enum',
                    options: ['24VDC','120VAC','240VAC'] }],
  Specialty:     [],
};

// Card type classification sets — used across form, detail, and operations to
// decide which sub-panels (IO points/power bus vs. network address) to show.
export const CARD_TYPE_IO_TYPES       = new Set(['Analog', 'Digital']);
export const CARD_TYPE_NET_TYPES      = new Set(['Controller', 'Communication']);
// Specialty is included here because it has physical terminals even though it
// has no IO points or power bus of its own.
export const CARD_TYPE_TERMINAL_TYPES = new Set(['Analog', 'Digital', 'Specialty']);

// Asset classes whose network connection is modeled as a multi-port Network Ports
// table (like PLC Controller/Communication cards) rather than a single Network
// field. Extend this set — not scattered per-file class checks — to add the UI to
// another asset class.
export const ASSET_CLASS_NETWORK_PORTS = new Set(['Field Device', 'HMI']);

// Most VLANs a Network Switch subtype can carry (Managed: no limit). Read by the
// VLAN table (hides "+ Add Network" at the limit) and by save validation
// (validateSwitchVlanLimit), so a subtype change can't leave too many (NET-06).
export const SWITCH_VLAN_LIMITS: Readonly<Record<string, number>> = { Router: 2, Unmanaged: 1 };

// The pre-Network-Ports single-connection fields that networkPorts[] replaced.
// One list each, shared by the startup migration (network-migration.ts) and every
// save path that clears them, so the two can't drift apart.
export const LEGACY_ASSET_NETWORK_KEYS = ['networkId', 'ipAddress', 'subnetMask', 'gateway', 'nodeAddress'] as const;
// PLC cards also stored a card-level protocol alongside the address.
export const LEGACY_SLOT_NETWORK_KEYS  = [...LEGACY_ASSET_NETWORK_KEYS, 'protocol'] as const;

/**
 * True when an asset connects to the network `id` by any route: a legacy scalar
 * networkId, a switch VLAN, a network port, or a network port on one of a PLC's
 * Controller/Communication cards (including a card's legacy scalar networkId).
 * The single definition of "on this network", shared by the network list card's
 * count and the delete dialog, so the two always agree with each other.
 */
/**
 * True when "+ Add <child>" on a parent page links the child through a network
 * port rather than by setting `parentField` (assets added from a network page).
 * Shared by the picker, the new-asset form preset and the picker's save (NET-04).
 */
export function linksViaNetworkPort(childType: string, parentField: string): boolean {
  return childType === 'assets' && parentField === 'networkId';
}

export function assetUsesNetwork(a: AssetChildLookup, id: string): boolean {
  if (a.networkId === id) return true;
  if (a.switchNetworks?.some(sn => sn.networkId === id)) return true;
  if (a.networkPorts?.some(p => p.networkId === id)) return true;
  return a.assetClass === 'PLC' && !!a.slots?.some(s =>
    !!s.cardType && CARD_TYPE_NET_TYPES.has(s.cardType)
    && (s.networkId === id || !!s.networkPorts?.some(p => p.networkId === id)));
}

/* ---- ICON SVG CONSTANTS ---- */
export const ICON_RM      = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
export const ICON_TRASH   = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>`;
export const ICON_BACK    = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>`;
export const ICON_PLUS    = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;
export const ICON_CHEVRON = `<svg class="det-toggle-chevron" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;
export const ICON_CHECK   = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`;
export const ICON_CIRCLE  = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/></svg>`;
// Notes/attachments indicator for checklist detail toggle
export const ICON_NOTE      = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`;
// Duplicate/copy icon — shared between the entity "Duplicate" button and the slot duplicate action
export const ICON_DUPLICATE = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
// Drag-handle grip (6-dot) for drag-to-reorder slot rows
export const ICON_GRIP      = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="9" cy="5" r="1.5"/><circle cx="15" cy="5" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="19" r="1.5"/><circle cx="15" cy="19" r="1.5"/></svg>`;
// Plain up/down chevrons — no embedded class so they work as generic action button icons
export const ICON_CHEVRON_UP   = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>`;
export const ICON_CHEVRON_DOWN = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;

export const ENTITY: Record<EntityType, EntityConfig> = {
  areas: {
    label: 'Area', plural: 'Areas', store: 'areas',
    color: '#7c3aed', bgColor: '#ede9fe', badgeClass: 'badge-area',
    noImages: true,
    fields: [
      { key: 'name', label: 'Name', type: 'text', required: true },
    ],
    getSubtitle: () => '',
    getChildren: [
      { label: 'Panels', store: 'panels', field: 'areaId' },
    ],
  },

  panels: {
    label: 'Panel', plural: 'Panels', store: 'panels',
    color: '#0891b2', bgColor: '#e0f2fe', badgeClass: 'badge-panel',
    requiredPhotoSlots: ['Nameplate', 'Front (Doors Closed)', 'Front (Doors Open)'],
    fields: [
      { key: 'name',        label: 'Name',             type: 'text',     required: true },
      { key: 'areaId',      label: 'Area',             type: 'ref',      refStore: 'areas', filterChip: true },
      { key: 'location',    label: 'Location',         type: 'text' },
      { key: 'manufacturer',label: 'Manufacturer',     type: 'text' },
      { key: 'description', label: 'Description',      type: 'textarea' },
      // Nameplate Data
      { key: 'voltageLevel', label: 'Voltage',  type: 'enum', section: 'Nameplate Data',
                    options: ['24VDC','120VAC','240VAC', '480VAC','600VAC'] },
      { key: 'npPhase',          label: 'Phase',            type: 'enum',    options: ['1','3'], section: 'Nameplate Data' },
      { key: 'npSccr',           label: 'SCCR',             type: 'text',    section: 'Nameplate Data' },
      { key: 'npFla',            label: 'FLA',              type: 'text',    section: 'Nameplate Data' },
      { key: 'npLargestMotorHp', label: 'Largest Motor HP', type: 'text', section: 'Nameplate Data' },
      { key: 'nemaRating', label: 'NEMA Rating', type: 'enum', section: 'Nameplate Data',
        options: ['NEMA 1','NEMA 2','NEMA 3','NEMA 3R','NEMA 3S','NEMA 3X','NEMA 3RX','NEMA 4','NEMA 4X','NEMA 5','NEMA 6','NEMA 6P','NEMA 7','NEMA 9','NEMA 12','NEMA 12K','NEMA 13'] },
      { key: 'npDrawingRef', label: 'Drawing Reference', type: 'text', section: 'Nameplate Data' },
      // Physical Sizing
      { key: 'physH', label: 'Height', type: 'text', section: 'Physical Sizing' },
      { key: 'physW', label: 'Width',  type: 'text', section: 'Physical Sizing' },
      { key: 'physD', label: 'Depth',  type: 'text', section: 'Physical Sizing' },
      // Backpanel Sizing
      { key: 'bpH', label: 'Backpanel Height', type: 'text', section: 'Backpanel Sizing' },
      { key: 'bpW', label: 'Backpanel Width',  type: 'text', section: 'Backpanel Sizing' },
      // Clearance
      { key: 'clrFront',  label: 'Front',  type: 'text', section: 'Clearance' },
      { key: 'clrBack',   label: 'Back',   type: 'text', section: 'Clearance' },
      { key: 'clrLeft',   label: 'Left',   type: 'text', section: 'Clearance' },
      { key: 'clrRight',  label: 'Right',  type: 'text', section: 'Clearance' },
      { key: 'clrTop',    label: 'Top',    type: 'text', section: 'Clearance' },
      { key: 'clrBottom', label: 'Bottom', type: 'text', section: 'Clearance' },
      // Notes at the bottom
      { key: 'notes', label: 'Notes', type: 'textarea' },
    ],
    getSubtitle: (item, refs) => refs?.areas?.[item.areaId]?.name || '—',
    getChildren: [
      { label: 'Power',           store: 'power',    field: 'panelId' },
      { label: 'Safety Circuits', store: 'safety',   field: 'panelId' },
      { label: 'Assets',   store: 'assets',   field: 'panelId' },
    ],
  },

  power: {
    label: 'Power', plural: 'Power', store: 'power',
    color: '#b45309', bgColor: '#fef3c7', badgeClass: 'badge-power',
    requiredPhotoSlots: ['Device', 'Part Number', 'Input Wiring', 'Output Wiring'],
    itemTables: [
      { key: 'inputWiring',  label: 'Input Wiring'  },
      { key: 'outputWiring', label: 'Output Wiring' },
    ],
    fields: [
      { key: 'name',         label: 'Name',         type: 'text',     required: true },
      { key: 'panelId',      label: 'Panel',        type: 'ref',      refStore: 'panels', filterChip: true },
      { key: 'manufacturer', label: 'Manufacturer', type: 'text' },
      { key: 'partNumber',   label: 'Part Number',  type: 'text' },
      { key: 'description',  label: 'Description',  type: 'textarea' },
      { key: 'drawingRef', label: 'Drawing Reference', type: 'text'},
      ...PHYS_SIZE_FIELDS,
      ...CLEARANCE_FIELDS,
      // Input Power
      { key: 'inVoltage',           label: 'Voltage',            type: 'enum',                      section: 'Input Power',
        options: ['24VDC','120VAC','240VAC', '480VAC','600VAC','Other'],},
      { key: 'inAmperage',          label: 'Amperage',           type: 'text',                       section: 'Input Power' },
      { key: 'inPhase',             label: 'Phase',              type: 'enum', options: ['1', '3'],  section: 'Input Power' },
      { key: 'inCircuitProtection', label: 'Circuit Protection', type: 'text',                       section: 'Input Power' },
      // Output Power
      { key: 'outVoltage',  label: 'Voltage',  type: 'enum',                      section: 'Output Power',
        options: ['5VDC','24VDC','24VAC','120VAC','240VAC', '480VAC','600VAC', 'Other'],},
      { key: 'outAmperage', label: 'Amperage', type: 'text',                      section: 'Output Power' },
      { key: 'outPhase',    label: 'Phase',    type: 'enum', options: ['1', '3'], section: 'Output Power' },
      { key: 'notes', label: 'Notes', type: 'textarea' },
    ],
    getSubtitle: (item, refs) => refs?.panels?.[item.panelId]?.name || '—',
    getChildren: [
      { label: 'Safety Circuits', store: 'safety', field: 'powerId' },
      { label: 'Assets', store: 'assets', field: 'powerId',
        countFn: (all, id) => all.filter(a => a.powerId === id || (a.assetClass === 'PLC' && a.slots?.some(s => s.powerBus?.some(pb => pb.type === 'Power' && pb.refId === id)))).length },
    ],
  },

  safety: {
    label: 'Safety Circuit', plural: 'Safety Circuits', store: 'safety',
    color: '#dc2626', bgColor: '#fee2e2', badgeClass: 'badge-safety',
    fields: [
      { key: 'name',           label: 'Name',             type: 'text',     required: true },
      { key: 'panelId',        label: 'Panel',            type: 'ref',      refStore: 'panels', filterChip: true },
      { key: 'powerId',        label: 'Power (optional)', type: 'ref',      refStore: 'power',   required: false },
      { key: 'safetyCategory', label: 'Safety Category',  type: 'enum',     options: ['CAT B','CAT 1','CAT 2','CAT 3','CAT 4','PLa','PLb','PLc','PLd','PLe','SIL 1','SIL 2','SIL 3'] },
      { key: 'description',    label: 'Description',      type: 'textarea' },
      { key: 'drawingRef', label: 'Drawing Reference', type: 'text'},
      { key: 'notes',          label: 'Notes',            type: 'textarea' },
    ],
    getSubtitle: (item, refs) => refs?.panels?.[item.panelId]?.name || '—',
    getChildren: [
      { label: 'Assets', store: 'assets', field: 'safetyId',
        countFn: (all, id) => all.filter(a => a.safetyId === id || (a.assetClass === 'PLC' && a.slots?.some(s => s.powerBus?.some(pb => pb.type === 'Safety Circuit' && pb.refId === id)))).length },
    ],
  },

  networks: {
    label: 'Network', plural: 'Networks', store: 'networks',
    color: '#16a34a', bgColor: '#dcfce7', badgeClass: 'badge-network',
    noImages: true,
    fields: [
      { key: 'name',        label: 'Name',          type: 'text',  required: true },
      { key: 'networkType', label: 'Network Type',  type: 'enum',  required: true,
        options: ['Ethernet','ControlNet','DeviceNet','DH+','Remote-IO','Serial','Other'] },
      { key: 'description', label: 'Description',    type: 'textarea' },
      { key: 'notes',       label: 'Notes',          type: 'textarea' },
    ],
    protocolFields: {
      'Ethernet': [
        { key: 'ipRange',  label: 'IP Range / Subnet', type: 'text', section: 'Network Configuration' },
        { key: 'gateway',  label: 'Gateway',            type: 'text', section: 'Network Configuration' },
        { key: 'vlanId',   label: 'VLAN ID',            type: 'text', section: 'Network Configuration' },
      ],
      'ControlNet': [],
      'DeviceNet': [
        { key: 'powerId', label: 'Power Supply', type: 'ref', refStore: 'power', section: 'Network Configuration' },
        { key: 'baudRate', label: 'Baud Rate', type: 'enum', section: 'Network Configuration',
          options: ['125K','250K','500K'] },
      ],
      'DH+': [
        { key: 'dhChannel', label: 'Channel', type: 'enum', section: 'Network Configuration',
          options: ['A','B'] },
        { key: 'baudRate', label: 'Baud Rate', type: 'enum', section: 'Network Configuration',
          options: ['57.6K','115.2K','230.4K'] },
      ],
      'Remote-IO': [
        { key: 'baudRate', label: 'Baud Rate', type: 'enum', section: 'Network Configuration',
          options: ['57.6K','115.2K','230.4K'] },
      ],
      'Serial': SERIAL_FIELDS,
    },
    getSubtitle: (item, refs) => {
      const panel = item.panelId ? refs?.panels?.[item.panelId]?.name : null;
      const area  = item.areaId  ? refs?.areas?.[item.areaId]?.name  : null;
      if (panel && area) return `${area} / ${panel}`;
      return panel || area || 'Plant-wide';
    },
    getChildren: [
      { label: 'Assets', store: 'assets', field: 'networkId',
        // A network doesn't own its devices: deleting it disconnects them,
        // never offers to delete them (see linkOnly in deleteItem).
        linkOnly: true,
        countFn: (all, id) => all.filter(a => assetUsesNetwork(a, id)).length },
    ],
  },

  assets: {
    label: 'Asset', plural: 'Assets', store: 'assets',
    color: '#475569', bgColor: '#f1f5f9', badgeClass: 'badge-asset',
    requiredPhotoSlots: ['Device Front', 'Part Number'],
    fields: [
      { key: 'name',          label: 'Name',          type: 'text', required: true },
      { key: 'assetClass',    label: 'Device Class',  type: 'enum', options: ['Network Switch','PLC','HMI','Field Device'], required: true, enumFilterChip: true },
      { key: 'assetSubclass', label: 'Subtype',       type: 'enum', options: [] },
      { key: 'areaId',       label: 'Area',         type: 'ref',  refStore: 'areas' },
      { key: 'panelId',       label: 'Panel',         type: 'ref',  refStore: 'panels' },
      { key: 'powerId',        label: 'Power', type: 'ref',      refStore: 'power'},
      { key: 'manufacturer',  label: 'Manufacturer',  type: 'text' },
      { key: 'partNumber',    label: 'Part Number',   type: 'text' },
      { key: 'description',   label: 'Description',   type: 'textarea' },
      { key: 'drawingRef', label: 'Drawing Reference', type: 'text'},
      ...PHYS_SIZE_FIELDS,
      ...CLEARANCE_FIELDS,
      { key: 'notes', label: 'Notes', type: 'textarea' },
    ],
    getSubtitle: item => {
      if (!item.assetClass) return '';
      return item.assetSubclass ? `${item.assetClass} — ${item.assetSubclass}` : item.assetClass;
    },
    networkTypeFields: {
      'Ethernet': [
        { key: 'ipAddress',  label: 'IP Address',  type: 'text', section: 'Network Address' },
        { key: 'subnetMask', label: 'Subnet Mask', type: 'text', section: 'Network Address' },
        { key: 'gateway',    label: 'Gateway',     type: 'text', section: 'Network Address' },
      ],
      'ControlNet': [
        { key: 'nodeAddress', label: 'Node Address', type: 'text', section: 'Network Address' },
      ],
      'DeviceNet': [
        { key: 'nodeAddress', label: 'Node Address', type: 'text', section: 'Network Address' },
      ],
      'Serial': [
        { key: 'nodeAddress', label: 'Node Address', type: 'text', section: 'Network Address' }
      ],
      'DH+': [
        { key: 'nodeAddress', label: 'Node Address', type: 'text', section: 'Network Address' },
      ],
      'Remote-IO': [
        { key: 'nodeAddress', label: 'Node Address', type: 'text', section: 'Network Address' },
      ],
    },
    cardTypeFields: PLC_CARD_TYPE_FIELDS,
    classFields: {
      // Every value of the assetClass enum (see the 'assetClass' field above) has an
      // entry here, even when empty — see assertEntityConfigComplete() below, which
      // checks this at dev-mode startup so a missing entry surfaces immediately
      // instead of silently yielding no class-specific fields for that asset class.
      'Network Switch': [],
      // PLC slots are managed dynamically via the Add Slot / reorder / duplicate controls
      // in the detail panel — no fixed slot count field is needed.
      'PLC': [],
      // Network connection is modeled via the Network Ports table (see
      // ASSET_CLASS_NETWORK_PORTS), not a class field here.
      'HMI': [],
      // Field Device covers both networked and non-networked (hardwired-only)
      // devices — a device that isn't networked simply has no ports in its
      // Network Ports table, rather than having two separate asset classes for
      // the presence/absence of a network connection. Also covers what used to
      // be a separate "VFD" class, folded in for the same reason (drives are
      // just another device with optional safety/network wiring).
      'Field Device': [
        { key: 'safetyId', label: 'Safety Circuit', type: 'ref', refStore: 'safety' },
      ],
    },
    classItemTables: {
      'Field Device': [
        { key: 'fieldDeviceWiring', label: 'Wiring', placeholder1: 'Terminal', placeholder2: 'Label' },
        { key: 'fieldDeviceParameters', label: 'Parameters', placeholder1: 'Parameter', placeholder2: 'Value' },
      ],
    },
    // Array-valued keys on an asset of each class that are handled by a
    // dedicated XLSX sub-data sheet rather than the flat per-class sheet.
    // Single source of truth for export.js (excludes these from the main
    // class sheet) and import.js (preserves these from the existing record
    // when re-importing the main class sheet, since that sheet never
    // carries them) — previously two independently hand-maintained copies
    // of the same map that had to be kept in sync by hand.
    classSubdataKeys: {
      'Network Switch': ['switchPorts', 'switchNetworks'],
      'PLC':             ['slots'],
      'Field Device':    ['fieldDeviceWiring', 'fieldDeviceParameters', 'networkPorts'],
      'HMI':             ['networkPorts'],
    },
    subclassChildren: {},
    classSubclasses: {
      'Network Switch': ['Managed', 'Unmanaged', 'Router'],
      'PLC':            [],
      'HMI':            [],
      'Field Device':   [],
    },
    subclassFields: {
      Managed: [
        { key: 'macAddress',      label: 'MAC Address',      type: 'text', section: 'Switch Details' },
        { key: 'firmwareVersion', label: 'Firmware Version', type: 'text', section: 'Switch Details' },
      ],
      Unmanaged: [
        { key: 'macAddress',      label: 'MAC Address',      type: 'text', section: 'Switch Details' },
        { key: 'firmwareVersion', label: 'Firmware Version', type: 'text', section: 'Switch Details' },
      ],
      Router: [
        { key: 'macAddress',      label: 'MAC Address',      type: 'text', section: 'Router Details' },
        { key: 'firmwareVersion', label: 'Firmware Version', type: 'text', section: 'Router Details' },
      ],
    },
    getChildren: [],
  },
};

export const ASSIGN_STORE_MAP: Record<string, EntityType | null> = {
  Plant: null,
  Area: 'areas',
  Panel: 'panels',
  Power: 'power',
  'Safety Circuit': 'safety',
  Network: 'networks',
};

/* ---- DEV-MODE COMPLETENESS CHECK ----
   Verifies every known assetClass / PLC card type / switch subclass actually
   has an entry in every lookup table keyed on it. These tables are read via
   optional chaining everywhere (e.g. `classFields?.[assetClass] || []`), so a
   missing entry today doesn't throw — it silently yields no class-specific
   fields, discovered only when a user notices a form section is empty. This
   turns that into a loud, named console warning at startup instead.

   Deliberately NOT run on every load (it's dev/CI tooling, not a runtime
   guard): called from init() only when the URL has ?debug=1. See
   PLC_CARD_TYPE_FIELDS and assets.classFields above for two real gaps this
   check found and fixed while it was being written. */
export function assertEntityConfigComplete(): string[] {
  const problems: string[] = [];
  const assetClassField = ENTITY.assets.fields.find(f => f.key === 'assetClass') as EnumFieldDef | undefined;
  const assetClasses = assetClassField?.options || [];
  const cardTypes     = Object.keys(PLC_CARD_TYPE_FIELDS);

  const classFields      = ENTITY.assets.classFields ?? {};
  const classSubclasses  = ENTITY.assets.classSubclasses ?? {};
  const subclassFields   = ENTITY.assets.subclassFields ?? {};

  for (const cls of assetClasses) {
    if (!Object.hasOwn(classFields, cls)) {
      problems.push(`assets.classFields is missing an entry for assetClass "${cls}"`);
    }
    if (!Object.hasOwn(classSubclasses, cls)) {
      problems.push(`assets.classSubclasses is missing an entry for assetClass "${cls}"`);
    }
  }

  for (const cls of assetClasses) {
    for (const sub of classSubclasses[cls] || []) {
      if (!Object.hasOwn(subclassFields, sub)) {
        problems.push(`assets.subclassFields is missing an entry for subclass "${sub}" (assetClass "${cls}")`);
      }
    }
  }

  for (const [setName, set] of Object.entries({
    CARD_TYPE_IO_TYPES, CARD_TYPE_NET_TYPES, CARD_TYPE_TERMINAL_TYPES,
  })) {
    for (const t of set) {
      if (!cardTypes.includes(t)) {
        problems.push(`PLC_CARD_TYPE_FIELDS is missing an entry for cardType "${t}" referenced by ${setName}`);
      }
    }
  }

  if (problems.length) {
    console.warn(`[entity-config completeness check] ${problems.length} gap(s) found:\n` + problems.map(p => ` - ${p}`).join('\n'));
  } else {
    console.info('[entity-config completeness check] OK — no gaps found.');
  }
  return problems;
}
