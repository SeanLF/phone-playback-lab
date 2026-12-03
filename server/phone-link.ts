// Which network the phone really reaches the Mac over, from Tailscale's own view of the phone
// (`tailscale status --json`, a peer's CurAddr) against the Mac's LAN addresses. A round only declares its link
// (--sim, --link wifi|cellular); this measures it (server/preflight.ts refuses a mismatch, the bank records it).
import { execFileSync } from 'node:child_process';
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os';

// wifi: the phone's direct address is in a subnet the Mac is on. other: a direct address elsewhere, or only
// through a relay. unknown: no phone found among the peers, or it is offline.
export type PhoneLink = 'wifi' | 'other' | 'unknown';

// What a peer in `tailscale status --json` (.Peer[*]) says; only the fields read here.
export interface Peer {
  HostName?: string;
  DNSName?: string;
  OS?: string;
  Online?: boolean;
  CurAddr?: string;
  Relay?: string;
}

export interface MacAddr {
  address: string;
  netmask: string;
}

const octets = (ip: string): number[] | null => {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const n = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : Number.NaN));
  return n.every((x) => x >= 0 && x <= 255) ? n : null;
};
const toInt = (o: number[]): number => o.reduce((acc, x) => acc * 256 + x, 0);
const ipInt = (ip: string): number | null => {
  const o = octets(ip);
  return o && toInt(o);
};

// Tailscale's own range: its address is the tunnel, not a LAN.
const inTailnet = (ip: number) => ip >= toInt([100, 64, 0, 0]) && ip <= toInt([100, 127, 255, 255]);
const inLoopback = (ip: number) => Math.floor(ip / 2 ** 24) === 127;

// A contiguous, non-empty mask: a /0 would call the whole internet "the LAN".
function maskInt(mask: string): number | null {
  const m = ipInt(mask);
  if (m === null || m === 0) return null;
  const host = ~m >>> 0;
  return (host & (host + 1)) === 0 ? m : null;
}

const sameSubnet = (a: number, b: number, mask: number) => (a & mask) >>> 0 === (b & mask) >>> 0;

export function phoneLink(peer: Peer | undefined, macAddrs: MacAddr[]): PhoneLink {
  if (!peer?.Online) return 'unknown';
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(peer.CurAddr ?? '');
  const theirs = m?.[1] ? ipInt(m[1]) : null;
  if (theirs === null) return 'other';
  const onLan = macAddrs.some(({ address, netmask }) => {
    const ours = ipInt(address);
    const mask = maskInt(netmask);
    if (ours === null || mask === null || inTailnet(ours) || inLoopback(ours)) return false;
    return sameSubnet(ours, theirs, mask);
  });
  return onLan ? 'wifi' : 'other';
}

// The Mac's IPv4 addresses with their masks (node:os), for phoneLink.
function macAddrs(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): MacAddr[] {
  return Object.values(interfaces).flatMap((list) =>
    (list ?? []).flatMap((i) =>
      i.family === 'IPv4' && !i.internal ? [{ address: i.address, netmask: i.netmask }] : [],
    ),
  );
}

// Which peer is the phone: the one named by LAB_PHONE_HOST (its Tailscale HostName, or the first label of its
// DNS name), else the only iOS peer. Several iOS peers and no name: none, rather than a guess.
export function phonePeer(peers: Peer[], host: string | undefined): Peer | undefined {
  const name = host?.trim().toLowerCase();
  if (name) return peers.find((p) => [p.HostName, p.DNSName?.split('.')[0]].some((n) => n?.toLowerCase() === name));
  const ios = peers.filter((p) => p.OS === 'iOS');
  return ios.length === 1 ? ios[0] : undefined;
}

// What to read the facts from: `tailscale status --json`'s text, the Mac's interfaces, LAB_PHONE_HOST.
export interface PhoneProbe {
  tailscale: () => string;
  interfaces: () => MacAddr[];
  host: string | undefined;
}

export const realProbe = (): PhoneProbe => ({
  tailscale: () => execFileSync('tailscale', ['status', '--json'], { encoding: 'utf8', timeout: 3000 }),
  interfaces: () => macAddrs(),
  host: process.env['LAB_PHONE_HOST'],
});

export function measurePhone(p: PhoneProbe): PhoneLink {
  try {
    const status = JSON.parse(p.tailscale()) as { Peer?: Record<string, Peer> | null };
    return phoneLink(phonePeer(Object.values(status.Peer ?? {}), p.host), p.interfaces());
  } catch {
    return 'unknown';
  }
}
