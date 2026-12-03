// The rules that decide which network the phone is on (server/phone-link.ts), as pure functions.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type MacAddr, measurePhone, type Peer, phoneLink, phonePeer } from './phone-link.ts';

const ip = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
const maskOf = (prefix: number) => ip(prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0);
const addr = fc.integer({ min: 0, max: 0xffffffff });
// A Mac LAN interface: a non-loopback, non-Tailscale address with a /1 to /32 mask.
const iface = fc
  .record({ n: addr, prefix: fc.integer({ min: 1, max: 32 }) })
  .filter(({ n }) => n >>> 24 !== 127 && !(n >= 0x64400000 && n <= 0x647fffff))
  .map(({ n, prefix }): MacAddr & { n: number; prefix: number } => ({
    address: ip(n),
    netmask: maskOf(prefix),
    n,
    prefix,
  }));
const online = (CurAddr: string): Peer => ({ Online: true, CurAddr });
const inside = (i: { n: number; prefix: number }, host: number) => {
  const mask = (0xffffffff << (32 - i.prefix)) >>> 0;
  return ip(((i.n & mask) | (host & ~mask)) >>> 0);
};

describe('phoneLink', () => {
  it('is wifi for any address inside one of the Mac subnets', () => {
    fc.assert(
      fc.property(fc.array(iface, { minLength: 1, maxLength: 4 }), addr, fc.nat(3), (ifaces, host, pick) => {
        const chosen = ifaces[pick % ifaces.length] as (typeof ifaces)[number];
        expect(phoneLink(online(`${inside(chosen, host)}:41641`), ifaces)).toBe('wifi');
      }),
    );
  });

  it('is other for a direct address outside every Mac subnet', () => {
    fc.assert(
      fc.property(fc.array(iface, { maxLength: 4 }), addr, (ifaces, theirs) => {
        const mask = (p: number) => (0xffffffff << (32 - p)) >>> 0;
        fc.pre(ifaces.every((i) => (i.n & mask(i.prefix)) >>> 0 !== (theirs & mask(i.prefix)) >>> 0));
        expect(phoneLink(online(`${ip(theirs)}:41641`), ifaces)).toBe('other');
      }),
    );
  });

  it('is other when the phone is only reached through a relay', () => {
    fc.assert(
      fc.property(fc.array(iface, { maxLength: 4 }), (ifaces) => {
        expect(phoneLink({ Online: true, CurAddr: '', Relay: 'test' }, ifaces)).toBe('other');
      }),
    );
  });

  it('is unknown without a peer or when it is offline', () => {
    const lan = [{ address: '192.0.2.10', netmask: '255.255.255.0' }];
    expect(phoneLink(undefined, lan)).toBe('unknown');
    expect(phoneLink({ Online: false, CurAddr: '192.0.2.77:41641' }, lan)).toBe('unknown');
  });

  it("never counts loopback, Tailscale's own range or an empty mask as the Mac's LAN", () => {
    expect(phoneLink(online('100.100.0.5:41641'), [{ address: '100.100.0.9', netmask: '255.255.255.0' }])).toBe(
      'other',
    );
    expect(phoneLink(online('127.0.0.2:1'), [{ address: '127.0.0.1', netmask: '255.0.0.0' }])).toBe('other');
    expect(phoneLink(online('198.51.100.5:1'), [{ address: '192.0.2.10', netmask: '0.0.0.0' }])).toBe('other');
  });
});

describe('phonePeer', () => {
  const peers: Peer[] = [
    { HostName: 'one', DNSName: 'one.example.ts.net.', OS: 'iOS' },
    { HostName: 'two', OS: 'iOS' },
    { HostName: 'desk', OS: 'macOS' },
  ];
  it('takes the peer LAB_PHONE_HOST names, by host name or the first label of its DNS name', () => {
    expect(phonePeer(peers, 'TWO')).toBe(peers[1]);
    expect(phonePeer(peers, 'one')).toBe(peers[0]);
    expect(phonePeer(peers, 'nobody')).toBeUndefined();
  });
  it('takes the only iOS peer, and none of several', () => {
    expect(phonePeer([peers[0] as Peer, peers[2] as Peer], undefined)).toBe(peers[0]);
    expect(phonePeer(peers, undefined)).toBeUndefined();
  });
});

describe('measurePhone', () => {
  it('is unknown when tailscale fails or answers nonsense', () => {
    const probe = { interfaces: () => [], host: undefined };
    expect(
      measurePhone({
        ...probe,
        tailscale: () => {
          throw new Error('not running');
        },
      }),
    ).toBe('unknown');
    expect(measurePhone({ ...probe, tailscale: () => 'not json' })).toBe('unknown');
    expect(measurePhone({ ...probe, tailscale: () => '{"Peer":null}' })).toBe('unknown');
  });
});
