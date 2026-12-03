// Which network the phone really reaches the Mac over, from Tailscale's own view of the phone
// (`tailscale status --json`, a peer's CurAddr) against the Mac's LAN addresses. A round only declares its link
// (--sim, --link wifi|cellular); this measures it (server/preflight.ts refuses a mismatch, the bank records it).
import { execFile } from 'node:child_process';
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);

// wifi: the phone's direct address is in a subnet the Mac is on. other: a direct address elsewhere. relay: still
// only through a relay after Tailscale tried for a direct path, so its network can't be told. unknown: no phone
// found among the peers, it is offline, or its address can't be read (IPv6, unparseable, no answer).
export type PhoneLink = 'wifi' | 'other' | 'relay' | 'unknown';

// What `tailscale ping` found: the last pong's path, a direct "ip:port" or a relay (DERP).
export type Ping = { direct: string } | 'relay';

// What a peer in `tailscale status --json` (.Peer[*]) says; only the fields read here.
export interface Peer {
  HostName?: string;
  DNSName?: string;
  OS?: string;
  Online?: boolean;
  TailscaleIPs?: string[];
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

// An IPv4 from "ip:port", also as an IPv4-mapped IPv6 ("[::ffff:ip]:port"); anything else (real IPv6) is null.
function directIpv4(addr: string): number | null {
  const m = /^(?:\[::ffff:(\d{1,3}(?:\.\d{1,3}){3})\]|(\d{1,3}(?:\.\d{1,3}){3})):\d+$/i.exec(addr);
  const ip = m?.[1] ?? m?.[2];
  return ip ? ipInt(ip) : null;
}

// ping: what `tailscale ping` found, which beats the peer's CurAddr (a status line that is empty when the path
// is idle or not yet direct); undefined: it gave no answer.
export function phoneLink(peer: Peer | undefined, macAddrs: MacAddr[], ping?: Ping): PhoneLink {
  if (!peer?.Online) return 'unknown';
  const seen = ping ?? (peer.CurAddr ? { direct: peer.CurAddr } : undefined);
  if (!seen) return 'unknown';
  if (seen === 'relay') return 'relay';
  const theirs = directIpv4(seen.direct);
  if (theirs === null) return 'unknown';
  const onLan = macAddrs.some(({ address, netmask }) => {
    const ours = ipInt(address);
    const mask = maskInt(netmask);
    if (ours === null || mask === null || inTailnet(ours) || inLoopback(ours)) return false;
    return sameSubnet(ours, theirs, mask);
  });
  return onLan ? 'wifi' : 'other';
}

// The last "via" in `tailscale ping`'s output: "pong from host (ip) via 192.0.2.7:41641 in 5ms" or "via DERP(xyz)".
export function parsePing(output: string): Ping | undefined {
  const last = [...output.matchAll(/\bvia (DERP\([^)]*\)|\[[0-9a-f:.]+\]:\d+|[\d.]+:\d+)/gi)].at(-1)?.[1];
  if (!last) return undefined;
  return /^DERP/i.test(last) ? 'relay' : { direct: last };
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

// What to read the facts from: `tailscale status --json`'s text, `tailscale ping`'s text for a peer (its
// Tailscale IP), the Mac's interfaces, LAB_PHONE_HOST.
export interface PhoneProbe {
  tailscale: () => Promise<string>;
  ping: (target: string) => Promise<string>;
  interfaces: () => MacAddr[];
  host: string | undefined;
}

export const realProbe = (): PhoneProbe => ({
  tailscale: async () => (await run('tailscale', ['status', '--json'], { encoding: 'utf8', timeout: 3000 })).stdout,
  // --until-direct (the default) keeps pinging until a direct path is made, at most 3 pings. It exits non-zero when
  // none answered; the output it printed still counts.
  ping: async (target) =>
    run('tailscale', ['ping', '-c', '3', target], { encoding: 'utf8', timeout: 10_000 }).then(
      (r) => r.stdout,
      (e: { stdout?: string }) => e.stdout ?? '',
    ),
  interfaces: () => macAddrs(),
  host: process.env['LAB_PHONE_HOST'],
});

export async function measurePhone(p: PhoneProbe): Promise<PhoneLink> {
  try {
    const status = JSON.parse(await p.tailscale()) as { Peer?: Record<string, Peer> | null };
    const peer = phonePeer(Object.values(status.Peer ?? {}), p.host);
    const target = peer?.TailscaleIPs?.[0];
    const ping = peer?.Online && target ? parsePing(await p.ping(target)) : undefined;
    return phoneLink(peer, p.interfaces(), ping);
  } catch {
    return 'unknown';
  }
}
