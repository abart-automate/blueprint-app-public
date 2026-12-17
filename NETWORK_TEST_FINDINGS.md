# Network feature: test findings

Tested 2026-12-16 on branch `test/network-feature`. Covers Network records, network ports (HMI, Field Device, PLC card), switch VLANs and ports, the network page, deleting a network, Excel export/import, and the screens for all of these on 9 phone, tablet and desktop sizes.

Every finding below is reproduced by a test. Fixed findings keep their test as an ordinary regression test, and their section starts with a **Fixed** note. Each test asserts the *correct* behaviour and is marked as an expected failure (`test.fail` / `it.fails`), so the suites stay green. When a defect is fixed, its test reports "expected to fail, but passed": remove the mark then. To see the real errors, run with `SHOW_DEFECTS=1`.

**Severity:** data loss · blocks the user · annoyance · cosmetic.

## Summary

| ID | Finding | Category | Severity | Status |
|---|---|---|---|---|
| NET-01 | Editing an old-style HMI or Field Device deletes its network link | Programming | Data loss | Fixed |
| NET-05 | Deleting a network can delete the devices on it | Programming, ease of use | Data loss | Fixed |
| NET-07 | Excel export → import loses network settings and switch wiring | Programming | Data loss | Fixed |
| NET-14 | Old-style PLC cards: link invisible, lost on edit, not counted | Programming | Data loss | Fixed |
| NET-02 | Quick Add can't create a Serial network | Programming, UI | Blocks the user | Fixed |
| NET-03 | Changing a network's type on its page doesn't show the new type's fields | Programming, UI | Blocks the user | Fixed |
| NET-04 | "+ Add Assets" on a network page creates a hidden old-style link | Programming, ease of use | Annoyance | Fixed |
| NET-06 | Switch VLAN changes leave ports and devices on the wrong network | Programming | Annoyance | Fixed |
| NET-08 | Changing a network's type keeps the old type's settings | Programming | Annoyance | Fixed |
| NET-09 | Weak IP address checks | Programming | Annoyance | Fixed |
| NET-10 | Two tabs adding a port produce duplicate port numbers | Programming | Annoyance | Fixed |
| NET-15 | Switch ports: duplicate names, same device on several ports | Programming, ease of use | Annoyance | Fixed |
| NET-11 | Unlabelled controls and small touch targets in the network tables | UI, accessibility | Annoyance | Fixed |
| NET-13 | The IP-range prefix looks like a typed value but isn't saved | UI, ease of use | Annoyance | Fixed |
| NET-16 | On landscape phones, tapping a PLC card's header hits its reorder buttons | UI | Annoyance | Fixed |
| NET-17 | Device names and classes heavily truncated on the network page (landscape phones) | UI | Cosmetic | Fixed |
| NET-18 | A network used as a switch VLAN could be changed away from Ethernet | Programming | Annoyance | Fixed |
| NET-19 | "Create New" from an assign picker opened a blank form on phones and tablets | Programming, UI | Blocks the user | Fixed |

---

## Data loss

### NET-01: Editing an old-style HMI or Field Device deletes its network link
**Fixed:** [js/network-migration.ts](js/network-migration.ts) moves old-style links into `networkPorts` at startup, and again when a record is opened (for records imported after startup), so the editor and the stored record always agree.

Records saved before network ports existed hold one `networkId` + `ipAddress` on the asset. The detail panel shows them as "Port 1", but the first autosave merges against the stored record, which has no `networkPorts`. The table looks unchanged, so the merge keeps the stored (empty) table, and `buildDetailItem` deletes the old fields anyway.

**Repro:** open an old-style HMI and change its Manufacturer. The network link and IP are gone. If you edit its IP instead, the save works but a false "Network Ports also changed in another tab" warning appears.
**Tests:** [e2e/network.spec.ts:198](e2e/network.spec.ts#L198), [e2e/network.spec.ts:208](e2e/network.spec.ts#L208)
**Fix:** take the merge baseline from the *stored* shape (`item.networkPorts || []`), or migrate the legacy fields into `networkPorts` on load before the baseline is taken ([js/renderers/detail.ts:456](js/renderers/detail.ts#L456)).

### NET-05: Deleting a network can delete the devices on it
**Fixed:** networks are marked `linkOnly`. Deleting one shows a single dialog that says how many devices will be disconnected, not deleted (counted the same way as the list card, by `assetUsesNetwork` in [js/entity-config.ts](js/entity-config.ts)), and never cascades.

The delete flow counts "children" by the old scalar `networkId` only ([js/operations.ts:370](js/operations.ts#L370)). If any device still has an old-style link, a second dialog asks "Delete associated items? … has 1 assets. Delete them too?", with **Delete** in the same place as the first dialog's Delete. Tapping Delete twice deletes those devices. The count is also wrong: on the test plant it says 1 of the 5 connected devices.

**Tests:** [e2e/network.spec.ts:390](e2e/network.spec.ts#L390) (count), [:398](e2e/network.spec.ts#L398) (second dialog appears), [:406](e2e/network.spec.ts#L406) (Delete twice deletes the HMI)
**Fix:** a network doesn't own devices. Skip the cascade for networks and show one dialog that lists every connected device (reuse the network page's child list), saying they will be disconnected, not deleted.

### NET-07: Excel export → import loses network settings and switch wiring
**Fixed:** column headers fall back to each key's own field label (`getFieldLabel` / `allFieldDefs` in [js/export.ts](js/export.ts)). Switch Networks now carries the VLAN address columns and Switch Ports a Connected Slot column, both written and read through one shared `ADDRESS_COLUMNS` list.

- **Network columns are labelled from the first network only** ([js/export.ts:566](js/export.ts#L566)). The other types' fields get headers the importer doesn't recognise ("Ip Range", "Vlan", "Dh Channel", "Power"), so their values are dropped on import. With an Ethernet network first, every DeviceNet network loses its power supply link.
- **The Switch Networks sheet has no VLAN IP, subnet or gateway** ([js/export.ts:269](js/export.ts#L269)).
- **The Switch Ports sheet has no slot number** ([js/export.ts:282](js/export.ts#L282), [js/import.ts:253](js/import.ts#L253)), so a port wired to a PLC card comes back wired to the rack as a whole.

**Tests:** [js/export-import-network.test.ts:43](js/export-import-network.test.ts#L43), [:60](js/export-import-network.test.ts#L60), [:80](js/export-import-network.test.ts#L80), [:85](js/export-import-network.test.ts#L85)
**Fix:** label columns per field key, not per first item (a fixed label for each protocol field). Add the address columns to Switch Networks and a Slot column to Switch Ports, on both export and import.

### NET-14: Old-style PLC cards: link invisible, lost on edit, not counted
**Fixed:** the same migration as NET-01 upgrades card links. The list card's count uses `assetUsesNetwork`, which also reads a card's old-style link.

A Communication or Controller card with a scalar `networkId` (pre-ports shape):
- shows **no ports** on its card page, because cards don't get the synthesised "Port 1" that assets get;
- **loses the link** on any edit, because `buildSlotDetailItem` deletes `networkId` and `nodeAddress` ([js/renderers/detail.ts:1337](js/renderers/detail.ts#L1337));
- is listed on the network page but counted as **0** on the network's list card, because `countFn` reads `networkPorts` only ([js/entity-config.ts:351](js/entity-config.ts#L351)).

**Tests:** [e2e/network.spec.ts:216](e2e/network.spec.ts#L216), [:223](e2e/network.spec.ts#L223), [:334](e2e/network.spec.ts#L334)
**Fix:** use `buildLegacyNetworkPortRow` for cards too, and make `countFn` use `getEntityNetworkPorts`, as the network page does.

---

## Blocks the user

### NET-02: Quick Add can't create a Serial network
**Fixed:** Quick Add now shows any required field the chosen type adds (Protocol for Serial) and saves it. The fields come from `getEffectiveFields`, so a required field added to any type later appears without more code ([js/renderers/quick-add.ts](js/renderers/quick-add.ts), `syncRequiredFields`).

Serial requires Protocol, but Quick Add shows only Name, Type and Description. Save shows "Protocol is required", with no Protocol field to fill. Since networks have no full form, Quick Add is the only way to create one.
**Test:** [e2e/network.spec.ts:55](e2e/network.spec.ts#L55) · Screenshot: `network-quick-add-serial.png`
**Fix:** render the chosen type's required fields in Quick Add, or don't require Protocol at creation.

### NET-03: Changing a network's type on its page doesn't show the new type's fields
**Fixed:** changing Network Type re-renders the page at once, keeping unsaved edits pending, and opens the section holding the new type's fields (`rerenderKeepingEdits` in [js/renderers/detail.ts](js/renderers/detail.ts)). Serial's Protocol appears and the change saves once it's filled.

The detail panel doesn't re-render when Network Type changes, so the new type's fields (e.g. DH+ Channel) appear only after reopening. Changing to **Serial** never saves: Protocol is required but not on screen, and leaving shows "Fix Before Leaving". The only way out is "Discard this edit".
**Tests:** [e2e/network.spec.ts:70](e2e/network.spec.ts#L70), [:77](e2e/network.spec.ts#L77)
**Fix:** re-render the field list on a `networkType` change, as the sheet form already does ([js/renderers/form.ts:284](js/renderers/form.ts#L284)).

---

## Annoyances

### NET-04: "+ Add Assets" on a network page creates a hidden old-style link
**Fixed:** the picker offers HMIs and Field Devices not yet on the network, and picking one adds a network port. "Create New" starts the form with a port on the network instead of the hidden scalar (`linksViaNetworkPort` in [js/entity-config.ts](js/entity-config.ts)). Fixing this exposed NET-19.

- **Existing devices are never offered.** The picker lists only assets that have an empty `networkId` key ([js/app.ts:421](js/app.ts#L421)), which current records never have, so the button always goes straight to "Add Asset".
- **The network is invisible on the form.** The new device's Network Ports table is empty.
- **The saved record uses the old shape.** It gets the scalar `networkId` and no port ([js/operations.ts:330](js/operations.ts#L330)), which then triggers NET-01 and NET-05.

**Test:** [e2e/network.spec.ts:350](e2e/network.spec.ts#L350)
**Fix:** for networks, preset a `networkPorts` row instead of the scalar, and let the picker offer devices with ports.

### NET-06: Switch VLAN changes leave ports and devices on the wrong network
**Fixed:** changing a VLAN's network moves the ports on it (all ports on an Unmanaged switch) and unwires any device not on the new network (`moveSwitchPort` in [js/renderers/tables.ts](js/renderers/tables.ts), shared with the per-port picker). A subtype change that exceeds the VLAN limit is refused until VLANs are removed (`validateSwitchVlanLimit`, limits in `SWITCH_VLAN_LIMITS`).

- **Managed or Router switch:** changing a VLAN row's network leaves every port on the old network, which is no longer a VLAN, and its select shows blank.
- **Unmanaged switch:** the cascade moves the ports but keeps their devices, even when a device isn't on the new network.
- **Changing the subtype:** switching Router → Unmanaged keeps 2 VLANs. The limit only hides the Add button.

**Tests:** [e2e/network.spec.ts:259](e2e/network.spec.ts#L259), [:273](e2e/network.spec.ts#L273), [:281](e2e/network.spec.ts#L281)
**Fix:** on a VLAN change, move or clear the matching ports and re-check their devices. On a subtype change, enforce the limit by asking which VLANs to keep.

### NET-08: Changing a network's type keeps the old type's settings
**Fixed:** saving drops the old type's settings (`dropOtherTypeFields` in [js/utils.ts](js/utils.ts)). Ports on the network keep their now-hidden addresses on purpose, so a type changed by mistake can be changed back without losing every device's IP. The report's first claim that these hidden IPs "still count in the duplicate-IP check" was wrong: the check compares addresses on the same network only, and no device can enter an IP on a non-Ethernet network, so a hidden IP never blocks anything.

An Ethernet network changed to ControlNet still stores `ipRange`, `gateway` and `vlanId`, which are exported and never shown again. Ports on it keep their (now hidden) IPs, which still count in the duplicate-IP check.
**Test:** [e2e/network.spec.ts:84](e2e/network.spec.ts#L84)
**Fix:** drop fields that don't belong to the new type. Warn when ports have addresses the new type doesn't use.

### NET-09: Weak IP address checks
**Fixed:** addresses are trimmed when typed and when compared, the same IP on two ports of one device is refused, a malformed IPv4 value is flagged red when you leave the field (a warning, it still saves), and duplicating a device clears its IPs (`isMalformedAddress`, `withoutIpAddresses` in [js/utils.ts](js/utils.ts)).

- `"192.0.2.20 "` (trailing space) passes the duplicate check, because table inputs aren't trimmed.
- The same IP on two ports of one device is accepted.
- `999.1.1` is accepted: there is no format check.
- Duplicating a device copies its IPs, so two devices share an address.

**Tests:** [e2e/network.spec.ts:153](e2e/network.spec.ts#L153), [:167](e2e/network.spec.ts#L167), [:177](e2e/network.spec.ts#L177), [:185](e2e/network.spec.ts#L185)
**Fix:** trim table inputs, include the device's own other ports in `validateUniqueIp`, validate dotted-quad format (warn rather than block), and clear IPs on duplicate.

### NET-10: Two tabs adding a port produce duplicate port numbers
**Fixed:** after the merge, a port whose number is already taken gets the next free one (`renumberDuplicatePorts` in [js/integrity.ts](js/integrity.ts)).

Each tab numbers its new port max+1, and the merge keeps both rows, giving two "Port 2"s.
**Test:** [e2e/network.spec.ts:368](e2e/network.spec.ts#L368)
**Fix:** renumber colliding new rows after the merge.

### NET-15: Switch ports: duplicate names, same device on several ports
**Fixed:** new ports are named after the highest "Port <n>" (`nextSwitchPortName`). A device already wired to another port of the same switch is listed but disabled, with "(on <port>)".

- New ports are named `Port <count+1>`, so deleting Port 1 and adding a port gives two "Port 2"s.
- A device already wired to one port is still offered for every other port.

**Tests:** [e2e/network.spec.ts:296](e2e/network.spec.ts#L296), [:306](e2e/network.spec.ts#L306)
**Fix:** name new ports after the highest existing number, and grey out devices already wired elsewhere (or warn).

### NET-11: Unlabelled controls and small touch targets in the network tables
**Fixed:** every select, input and remove button in the VLAN, switch-port and network-port tables has an accessible name. Address fields carry a visible caption (IP Address, Subnet Mask, Gateway, Node Address). On touch screens, remove buttons, add buttons, the detail panel's back and edit buttons, Quick Add's buttons and type chips are 44 px, and the card delete icon and section toggles have a 44 px hit area without changing the layout ([css/style.css](css/style.css)). Not changed: the PLC card reorder and duplicate buttons stay at 34 px, so a row of them still fits a narrow card.

- **No accessible names.** 13 controls in the VLAN, switch-port and port tables have no label: the network and device selects, the port-name and address inputs (placeholder only), and the VLAN and switch-port remove buttons. Network-port remove buttons do have one.
- **No visible labels once filled.** A filled HMI port shows three bare values (`192.0.2.30`, `255.255.255.0`, `192.0.2.1`), and nothing says which is the IP, the subnet or the gateway (`network-hmi-ports.png`).
- **Small touch targets (identical on every device size).**

  | Control | Size | Where |
  |---|---|---|
  | Remove buttons | 30 px | VLANs, switch ports, network ports, PLC cards |
  | Reorder and duplicate buttons | 34 px | PLC cards |
  | Delete icon | 20 px | Device cards on the network page |
  | Section toggle ("Assets (5)") | 16 px tall | Network page |
  | Cancel / Save and the type chips | 28 px tall | Quick Add |

**Test:** [tests/ui/network.spec.ts:184](tests/ui/network.spec.ts#L184) · Audit per device: `test-results/ui/<device>/network-audit.json`
**Fix:** visible labels on address inputs (or a small caption row), `aria-label`s on selects and remove buttons, and a 44 px minimum hit area on touch layouts.

### NET-13: The IP-range prefix looks like a typed value but isn't saved
**Fixed:** the prefix is shown in the placeholder ("IP Address (198.51.100.…)"), typed in when you focus an empty field, and removed again if you leave without adding to it. Pasting a whole address after it replaces the prefix instead of doubling it.

Picking an Ethernet network that has an IP range puts `198.51.100.` *into* the IP input as its value. It's never saved, so after reopening the field is empty and it looks like the entry was lost.
**Test:** [e2e/network.spec.ts:142](e2e/network.spec.ts#L142)
**Fix:** show the prefix as the placeholder, or save it once the user finishes the address.

### NET-16: On landscape phones, tapping a PLC card's header hits its reorder buttons
**Fixed:** in a card narrower than 420 px the action buttons wrap onto a line of their own, right-aligned (CSS container query on `.rack-slot-row`). Now pinned by a UI test on all 9 device sizes, which fails on 4 of them without the fix (portrait phones and iPad too, once the delete button became 44 px).

In the tablet layout on landscape phones, the middle of a card's header row is covered by the move up / move down / duplicate buttons. A tap meant to open the card moves it instead: nothing happens on the first card, but any other card gets moved. Seen with a probe on iPhone 15 and iPhone SE landscape (Android landscape was fine). Not pinned by a test: the UI test opens cards by their name line and has a comment pointing here. Screenshot: `network-plc-card-list.png`.
**Fix:** move the action buttons to a row of their own on narrow layouts, or make the card name the tap target.

### NET-18: A network used as a switch VLAN could be changed away from Ethernet
Found while fixing NET-08: the new integrity check flagged it. Changing a VLAN network to ControlNet left the switch with a VLAN on a non-Ethernet network.
**Fixed:** the change is refused with "VLANs must be Ethernet, and <switch> uses this network as a VLAN. Remove it there first." (`validateNetworkVlanUse` in [js/operations.ts](js/operations.ts), used by both the form and the detail panel.)
**Test:** e2e/network.spec.ts, "a network a switch uses as a VLAN can't be changed away from Ethernet"

### NET-19: "Create New" from an assign picker opened a blank form on phones and tablets
Found while fixing NET-04. "Create New" closes the picker and opens the form, but the picker's close timer (300 ms) then hid the sheet and emptied it. This affected every "+ Add …" picker, not only networks.
**Fixed:** the close timer does nothing if a form has opened meanwhile ([js/app.ts](js/app.ts), `closeSheet`).
**Test:** e2e/network.spec.ts, "+ Add Assets" … "connects the new device through a network port" (fails on tablet and mobile without the fix)

---

## Cosmetic

### NET-17: Device names and classes heavily truncated on the network page
**Fixed:** in a child card narrower than 340 px the thumbnail shrinks to 40 px and the name may take two lines. A long class (e.g. "Network Switch — Router") can still be cut at the end of the second line.

On iPhone SE landscape, cards on the network page cut names and classes to a few letters ("Operator HMI…", "Edge Router N…", "PL…"). The text is clipped cleanly, with no overflow. Screenshot: `test-results/ui/iphone-se-landscape/network-network-page.png`.

---

## Seen in walkthroughs but not pinned by a test

- **A device's switch port is invisible from the device.** Which switch port a device is plugged into is stored only on the switch. The HMI's or PLC card's page doesn't show it, so answering "what's on switch port 3?" or "where is this HMI plugged in?" means opening every switch.
- **The two sides don't stay in step.** Changing a device port's network doesn't update the switch port that wires it (the switch port keeps the old VLAN), and nothing warns.
- **No hint in the device list.** A switch port's device list offers only devices already on that Ethernet network. A new device with no port yet isn't listed, and nothing says why.
- **Networks can't be assigned to an area or panel.** No field exists. Every network reads "Plant-wide", and area cards count networks only if they came from an import (`assignedToType`/`assignedToId`).

## Suspected from code review, not reproduced

- PLC card `networkPorts` imported from the Excel JSON column aren't run through id remapping ([js/import.ts:312](js/import.ts#L312)), so network ids from another plant may not resolve.
- JSON merge import doesn't check incoming IPs against existing ones.

## What was added

| File | Purpose |
|---|---|
| [e2e/network.spec.ts](e2e/network.spec.ts) | 44 tests per device project: records, ports, switches, network page, deleting, legacy records, two tabs |
| [e2e/fixtures/network-plant.ts](e2e/fixtures/network-plant.ts) | Every network type, Field Device, Router, Unmanaged switch, old-style records |
| [e2e/helpers/nav.ts](e2e/helpers/nav.ts) | Shared navigation helpers, moved out of `consistency.spec.ts` |
| [e2e/helpers/invariants.ts](e2e/helpers/invariants.ts) | New checks run after **every** e2e test: one IP per network, VLANs Ethernet-only, VLAN limits per subtype, switch ports only on their switch's VLANs, card `networkId` refs |
| [js/export-import-network.test.ts](js/export-import-network.test.ts) | Excel header and sheet round-trip checks |
| [tests/ui/network.spec.ts](tests/ui/network.spec.ts), [tests/ui/layout.ts](tests/ui/layout.ts) | Screenshots, layout, touch-target and label audit of every network view on 9 sizes |
