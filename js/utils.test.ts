import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { debounce, formatRelativeTime, isMalformedAddress, nextSwitchPortName, withoutIpAddresses } from './utils.js';

/* ============================================================
   debounce() — new reusable primitive backing the detail-panel
   autosave tick (js/renderers/detail.js). First unit tests in the repo
   for app logic (see the autosave plan's Verification section).
   ============================================================ */
describe('debounce', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not call fn until the delay elapses', () => {
    const fn = vi.fn();
    const debounced = debounce(fn, 1000);
    debounced();
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(999);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('collapses rapid repeated calls into a single trailing invocation with the latest args', () => {
    const fn = vi.fn();
    const debounced = debounce(fn, 1000);
    debounced('a');
    vi.advanceTimersByTime(500);
    debounced('b');
    vi.advanceTimersByTime(500);
    expect(fn).not.toHaveBeenCalled(); // only 500ms since the last call
    vi.advanceTimersByTime(500);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith('b');
  });

  it('cancel() prevents a pending call from ever firing', () => {
    const fn = vi.fn();
    const debounced = debounce(fn, 1000);
    debounced();
    debounced.cancel();
    vi.advanceTimersByTime(5000);
    expect(fn).not.toHaveBeenCalled();
  });

  it('flush() runs a pending call immediately, with its latest args, and cancels the timer', () => {
    const fn = vi.fn();
    const debounced = debounce(fn, 1000);
    debounced('x');
    debounced.flush();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith('x');
    vi.advanceTimersByTime(5000);
    expect(fn).toHaveBeenCalledTimes(1); // no second call from the (now-cancelled) timer
  });

  it('flush() is a no-op when nothing is pending', () => {
    const fn = vi.fn();
    const debounced = debounce(fn, 1000);
    debounced.flush();
    expect(fn).not.toHaveBeenCalled();
  });

  it('a call after the timer fires starts a fresh debounce window', () => {
    const fn = vi.fn();
    const debounced = debounce(fn, 1000);
    debounced('first');
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
    debounced('second');
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenLastCalledWith('second');
  });
});

/* ============================================================
   formatRelativeTime() — used by the Recent Changes (undo history) panel
   ============================================================ */
describe('formatRelativeTime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports "just now" for a timestamp a couple seconds ago', () => {
    expect(formatRelativeTime(new Date('2026-01-01T11:59:58.000Z').toISOString())).toBe('just now');
  });

  it('reports seconds ago', () => {
    expect(formatRelativeTime(new Date('2026-01-01T11:59:30.000Z').toISOString())).toBe('30s ago');
  });

  it('reports minutes ago', () => {
    expect(formatRelativeTime(new Date('2026-01-01T11:55:00.000Z').toISOString())).toBe('5m ago');
  });

  it('reports hours ago', () => {
    expect(formatRelativeTime(new Date('2026-01-01T09:00:00.000Z').toISOString())).toBe('3h ago');
  });

  it('reports days ago', () => {
    expect(formatRelativeTime(new Date('2025-12-30T12:00:00.000Z').toISOString())).toBe('2d ago');
  });

  it('returns an empty string for an unparseable timestamp', () => {
    expect(formatRelativeTime('not-a-date')).toBe('');
  });
});

/* ============================================================
   IP address helpers (NET-09 in NETWORK_TEST_FINDINGS.md).
   Test addresses are RFC 5737 documentation ranges.
   ============================================================ */
describe('isMalformedAddress', () => {
  it('accepts dotted-quad IPv4 addresses, with stray spaces, and empty values', () => {
    expect(isMalformedAddress('ipAddress', '192.0.2.10')).toBe(false);
    expect(isMalformedAddress('ipAddress', ' 192.0.2.10 ')).toBe(false);
    expect(isMalformedAddress('subnetMask', '255.255.255.0')).toBe(false);
    expect(isMalformedAddress('gateway', '')).toBe(false);
  });

  it('flags short, out-of-range or non-numeric addresses', () => {
    expect(isMalformedAddress('ipAddress', '999.1.1')).toBe(true);
    expect(isMalformedAddress('ipAddress', '192.0.2.256')).toBe(true);
    expect(isMalformedAddress('gateway', '192.0.2.x')).toBe(true);
  });

  it('ignores node addresses, which aren\'t IPs', () => {
    expect(isMalformedAddress('nodeAddress', '5')).toBe(false);
  });
});

describe('withoutIpAddresses', () => {
  it('clears IPs on ports, VLANs and PLC card ports, keeping everything else', () => {
    const out = withoutIpAddresses({
      id: 'a', name: 'Test Device',
      networkPorts:   [{ portNumber: 1, networkId: 'n1', ipAddress: '192.0.2.10', subnetMask: '255.255.255.0' }],
      switchNetworks: [{ networkId: 'n1', ipAddress: '192.0.2.1' }],
      slots: [{ slotNumber: 0, networkPorts: [{ portNumber: 1, networkId: 'n1', ipAddress: '192.0.2.20' }] }, { slotNumber: 1 }],
    });
    expect(out.networkPorts).toEqual([{ portNumber: 1, networkId: 'n1', subnetMask: '255.255.255.0' }]);
    expect(out.switchNetworks).toEqual([{ networkId: 'n1' }]);
    expect(out.slots).toEqual([{ slotNumber: 0, networkPorts: [{ portNumber: 1, networkId: 'n1' }] }, { slotNumber: 1 }]);
  });
});

describe('nextSwitchPortName (NET-15)', () => {
  it('numbers after the highest "Port <n>", not after the row count', () => {
    expect(nextSwitchPortName([{ portName: 'Port 2' }])).toBe('Port 3');
    expect(nextSwitchPortName([])).toBe('Port 1');
  });

  it('never repeats a name when ports are custom-named', () => {
    expect(nextSwitchPortName([{ portName: 'WAN' }, { portName: 'LAN' }])).toBe('Port 3');
  });
});
