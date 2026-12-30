import os from 'node:os';
import type { NetInterface } from '../shared/types';

function ipToInt(ip: string): number {
  return ip.split('.').reduce((acc, o) => ((acc << 8) | Number(o)) >>> 0, 0);
}

function intToIp(n: number): string {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
}

export function broadcastOf(address: string, netmask: string): string {
  const ip = ipToInt(address);
  const mask = ipToInt(netmask);
  return intToIp(((ip & mask) | (~mask >>> 0)) >>> 0);
}

/** Interfaces IPv4 hors boucle locale. */
export function listInterfaces(): NetInterface[] {
  const out: NetInterface[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      out.push({ name, address: a.address, netmask: a.netmask, broadcast: broadcastOf(a.address, a.netmask) });
    }
  }
  return out;
}

/**
 * Interface à utiliser : celle nommée, sinon (automatique) celle du réseau de la destination, sinon une
 * interface en 2.x / 10.x (réseaux Art-Net habituels), sinon la première.
 */
export function findInterface(name: string | null, target?: string): NetInterface | null {
  const all = listInterfaces();
  if (name) return all.find((i) => i.name === name) ?? null;
  if (target && /^\d+\.\d+\.\d+\.\d+$/.test(target)) {
    const t = ipToInt(target);
    const same = all.find((i) => (ipToInt(i.address) & ipToInt(i.netmask)) === (t & ipToInt(i.netmask)));
    if (same) return same;
  }
  return all.find((i) => i.address.startsWith('2.') || i.address.startsWith('10.')) ?? all[0] ?? null;
}
