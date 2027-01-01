import { readFile, statfs } from 'node:fs/promises';
import { freemem } from 'node:os';
import { MB } from './limits.ts';

/** Memory the machine could give a new program, in MB: `MemAvailable`, or what `os` says. */
export async function memoryFreeMb(meminfo = '/proc/meminfo'): Promise<number> {
  try {
    const match = /^MemAvailable:\s+(\d+) kB/m.exec(await readFile(meminfo, 'utf8'));
    if (match) return Math.floor(Number(match[1]) / 1024);
  } catch {
    /* not Linux */
  }
  return Math.floor(freemem() / MB);
}

/** Free space of the apps' disk in MB, or null when it cannot be read. */
export async function diskFreeMb(folder: string): Promise<number | null> {
  try {
    const stats = await statfs(folder);
    return Math.floor((Number(stats.bavail) * Number(stats.bsize)) / MB);
  } catch {
    return null;
  }
}
