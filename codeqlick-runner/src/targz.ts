import { constants } from 'node:fs';
import { chmod, mkdir, open, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { writeAll } from './writeall.ts';
import { createGunzip } from 'node:zlib';

/**
 * The runner's own reader of `tar.gz` (architecture 8.5, "Starting an instance", step 2). It reads
 * what an app's build produced, which is code nobody has read, so it is strict and bounded:
 * everything is counted while decompressing, names are validated before anything is created, and
 * symbolic links are checked as a whole (following the archive's other links) and created last, so
 * nothing is ever written through one. Output belongs to whoever runs it (root), files 0644 or
 * 0755, folders 0755; owners, setuid and extended attributes of the archive are ignored.
 *
 * The caller gives an empty folder, syncs it and renames it; on a refusal it deletes the folder.
 */

/** Every refusal of an archive. Other errors (a full disk) are not refusals and propagate as they are. */
export class ArchiveRefused extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`Archive refused: ${reason}`);
    this.name = 'ArchiveRefused';
    this.reason = reason;
  }
}

export interface UnpackLimits {
  /** Decompressed bytes, headers and padding included. */
  maxBytes: number;
  /** Headers of every kind plus the folders created. */
  maxEntries: number;
  /** One pax or GNU long-name header. */
  maxMetaBytes: number;
  /** One path, in characters. */
  maxPathChars: number;
  /** One path or link target, in bytes (Linux refuses longer ones). */
  maxPathBytes: number;
  /** One part of a path, in bytes (Linux refuses longer ones). */
  maxPartBytes: number;
  /** Work spent checking every link together, in characters of path looked at. */
  maxLinkSteps: number;
  /** All names and link targets kept in memory. */
  maxNameBytesTotal: number;
}

export const DEFAULT_LIMITS: UnpackLimits = {
  maxBytes: 1024 * 1024 * 1024,
  maxEntries: 200_000,
  maxMetaBytes: 64 * 1024,
  maxPathChars: 1024,
  maxPathBytes: 2048,
  maxPartBytes: 255,
  maxLinkSteps: 400_000_000,
  maxNameBytesTotal: 64 * 1024 * 1024,
};

const BLOCK = 512;
const MAX_HOPS = 40;
const CHUNK = 64 * 1024;
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type Node =
  { kind: 'dir'; explicit: boolean } | { kind: 'file' } | { kind: 'link'; target: string };

/** Pull-based reader over the decompressed chunks; counts bytes as they arrive. */
class Reader {
  received = 0;
  private current: Buffer = Buffer.alloc(0);
  private offset = 0;
  private done = false;

  private readonly iterator: AsyncIterator<Buffer>;
  private readonly maxBytes: number;
  private readonly abort: () => void;

  constructor(iterator: AsyncIterator<Buffer>, maxBytes: number, abort: () => void) {
    this.iterator = iterator;
    this.maxBytes = maxBytes;
    this.abort = abort;
  }

  /** Up to `max` bytes, at least one; refuses at the end of the data. */
  async pull(max: number): Promise<Buffer> {
    while (this.offset >= this.current.length) {
      if (this.done) throw new ArchiveRefused('the archive is truncated');
      const next = await this.iterator.next();
      if (next.done) {
        this.done = true;
        throw new ArchiveRefused('the archive is truncated');
      }
      this.received += next.value.length;
      if (this.received > this.maxBytes) {
        this.abort();
        throw new ArchiveRefused(`more than ${this.maxBytes} bytes once unpacked`);
      }
      this.current = next.value;
      this.offset = 0;
    }
    const out = this.current.subarray(this.offset, this.offset + max);
    this.offset += out.length;
    return out;
  }

  async exact(n: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    let left = n;
    while (left > 0) {
      const part = await this.pull(left);
      parts.push(part);
      left -= part.length;
    }
    return parts.length === 1 ? (parts[0] as Buffer) : Buffer.concat(parts);
  }

  async skip(n: number): Promise<void> {
    let left = n;
    while (left > 0) left -= (await this.pull(left)).length;
  }

  /** Everything that is left; true when it is all zeros. */
  async restIsZero(): Promise<boolean> {
    let zero = true;
    for (;;) {
      if (this.offset < this.current.length) {
        if (this.current.subarray(this.offset).some((byte) => byte !== 0)) zero = false;
        this.offset = this.current.length;
      }
      if (this.done) return zero;
      const next = await this.iterator.next();
      if (next.done) {
        this.done = true;
        return zero;
      }
      this.received += next.value.length;
      if (this.received > this.maxBytes) {
        this.abort();
        throw new ArchiveRefused(`more than ${this.maxBytes} bytes once unpacked`);
      }
      this.current = next.value;
      this.offset = 0;
    }
  }
}

function isZeroBlock(block: Buffer): boolean {
  for (const byte of block) if (byte !== 0) return false;
  return true;
}

/** A NUL-terminated string field, strict UTF-8. */
function field(block: Buffer, start: number, end: number): string {
  let stop = start;
  while (stop < end && block[stop] !== 0) stop++;
  try {
    return UTF8.decode(block.subarray(start, stop));
  } catch {
    throw new ArchiveRefused('a name is not valid UTF-8');
  }
}

/** An octal field, or GNU base-256 when the top bit is set. Empty is zero. */
function number(block: Buffer, start: number, end: number, what: string): number {
  const first = block[start] as number;
  if (first & 0x80) {
    if (first === 0xff) throw new ArchiveRefused(`${what} is negative`);
    let value = BigInt(first & 0x7f);
    for (let i = start + 1; i < end; i++) value = (value << 8n) | BigInt(block[i] as number);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ArchiveRefused(`${what} is too large`);
    return Number(value);
  }
  let text = block.subarray(start, end).toString('latin1');
  text = text.replace(/^[ ]+/, '').replace(/[\0 ]+$/, '');
  if (text === '') return 0;
  if (!/^[0-7]{1,16}$/.test(text)) throw new ArchiveRefused(`${what} is not a valid number`);
  return parseInt(text, 8);
}

function checksumOk(block: Buffer): boolean {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : (block[i] as number);
  const raw = block.subarray(148, 156).toString('latin1').replace(/^[ ]+/, '');
  const text = raw.replace(/[\0 ]+$/, '');
  return /^[0-7]{1,8}$/.test(text) && parseInt(text, 8) === sum;
}

interface Pax {
  path?: string;
  linkpath?: string;
  size?: number;
}

/** `<length> <key>=<value>\n` records; strict, only path, linkpath and size are kept. */
function parsePax(body: Buffer): Pax {
  const out: Pax = {};
  let at = 0;
  while (at < body.length) {
    const space = body.indexOf(0x20, at);
    if (space < 0) throw new ArchiveRefused('a pax header is malformed');
    const digits = body.subarray(at, space).toString('latin1');
    if (!/^[1-9][0-9]{0,6}$/.test(digits)) throw new ArchiveRefused('a pax header is malformed');
    const length = Number(digits);
    const end = at + length;
    if (end > body.length || end <= space + 1 || body[end - 1] !== 0x0a) {
      throw new ArchiveRefused('a pax record has a wrong length');
    }
    const record = body.subarray(space + 1, end - 1);
    const equals = record.indexOf(0x3d);
    if (equals < 1) throw new ArchiveRefused('a pax record has no key');
    const key = record.subarray(0, equals).toString('latin1');
    let value: string;
    try {
      value = UTF8.decode(record.subarray(equals + 1));
    } catch {
      throw new ArchiveRefused('a pax value is not valid UTF-8');
    }
    if (key === 'path') out.path = value;
    else if (key === 'linkpath') out.linkpath = value;
    else if (key === 'size') {
      if (!/^[0-9]{1,15}$/.test(value)) throw new ArchiveRefused('a pax size is not a number');
      out.size = Number(value);
    }
    at = end;
  }
  return out;
}

/** Work left for checking all the links together, and when the event loop last had a turn. */
interface Budget {
  left: number;
  sinceYield: number;
}

const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Follows a link through the archive's other links to see that it never leaves the folder. The
 * steps of all links share one budget (chains of links can multiply them) and the loop is given
 * a turn every few thousand steps.
 */
async function validateLink(
  path: string,
  target: string,
  model: Map<string, Node>,
  budget: Budget,
): Promise<void> {
  let current = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const pending = target.split('/').reverse();
  let hops = 0;
  while (pending.length > 0) {
    if (--budget.left < 0) throw new ArchiveRefused('the links need too much work to check');
    const part = pending.pop() as string;
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (current === '') throw new ArchiveRefused(`the link ${path} leaves the folder`);
      const cut = current.lastIndexOf('/');
      current = cut < 0 ? '' : current.slice(0, cut);
      continue;
    }
    const key = current === '' ? part : `${current}/${part}`;
    budget.left -= key.length;
    // A turn for the event loop after about half a million characters looked at, however few steps.
    budget.sinceYield += key.length + 1;
    if (budget.sinceYield >= 500_000) {
      budget.sinceYield = 0;
      await yieldTurn();
    }
    const node = model.get(key);
    if (node?.kind === 'link') {
      if (++hops > MAX_HOPS) throw new ArchiveRefused(`the link ${path} loops or is too deep`);
      const next = node.target.split('/');
      for (let i = next.length - 1; i >= 0; i -= 1) pending.push(next[i] as string);
    } else {
      current = key;
    }
  }
}

export async function unpackTarGz(
  source: AsyncIterable<Uint8Array>,
  dest: string,
  limits: Partial<UnpackLimits> = {},
): Promise<{ entries: number; bytes: number }> {
  const max: UnpackLimits = { ...DEFAULT_LIMITS, ...limits };
  const gunzip = createGunzip();
  const input = Readable.from(source, { objectMode: false });
  input.on('error', (error) => gunzip.destroy(error));
  input.pipe(gunzip);
  const abort = () => {
    input.destroy();
    gunzip.destroy();
  };
  const reader = new Reader(
    gunzip[Symbol.asyncIterator]() as AsyncIterator<Buffer>,
    max.maxBytes,
    abort,
  );
  try {
    return await unpack(reader, dest, max);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (!(error instanceof ArchiveRefused) && code === 'ENAMETOOLONG') {
      throw new ArchiveRefused('a path is too long for the file system');
    }
    if (!(error instanceof ArchiveRefused) && typeof code === 'string' && code.startsWith('Z_')) {
      throw new ArchiveRefused(`the compressed data is corrupt or cut short (${code})`);
    }
    throw error;
  } finally {
    abort();
  }
}

async function unpack(
  reader: Reader,
  dest: string,
  max: UnpackLimits,
): Promise<{ entries: number; bytes: number }> {
  const model = new Map<string, Node>();
  const links: string[] = [];
  let entries = 0;
  let nameBytes = 0;
  let rootSeen = false;

  const count = () => {
    if (++entries > max.maxEntries) throw new ArchiveRefused(`more than ${max.maxEntries} entries`);
  };
  const keep = (text: string) => {
    nameBytes += Buffer.byteLength(text);
    if (nameBytes > max.maxNameBytesTotal) throw new ArchiveRefused('the names are too large');
  };

  /** The path as segments, or null for the root folder. */
  const clean = (raw: string, directory: boolean): string[] | null => {
    if (raw.includes('\0')) throw new ArchiveRefused('a name has a NUL');
    if (raw.length > max.maxPathChars) {
      throw new ArchiveRefused(`a path is longer than ${max.maxPathChars} characters`);
    }
    if (Buffer.byteLength(raw) > max.maxPathBytes) {
      throw new ArchiveRefused(`a path is longer than ${max.maxPathBytes} bytes`);
    }
    if (raw.startsWith('/')) throw new ArchiveRefused(`an absolute name: ${raw.slice(0, 80)}`);
    let name = raw;
    if (name === '.' || name === './') return null;
    if (name.startsWith('./')) name = name.slice(2);
    if (name.endsWith('/')) {
      if (!directory)
        throw new ArchiveRefused(`a file name ends with a slash: ${raw.slice(0, 80)}`);
      name = name.slice(0, -1);
    }
    const segments = name.split('/');
    for (const segment of segments) {
      if (segment === '') throw new ArchiveRefused(`an empty part in a name: ${raw.slice(0, 80)}`);
      if (segment === '.') throw new ArchiveRefused(`a "." part in a name: ${raw.slice(0, 80)}`);
      if (segment === '..') throw new ArchiveRefused(`a ".." in a name: ${raw.slice(0, 80)}`);
      if (Buffer.byteLength(segment) > max.maxPartBytes) {
        throw new ArchiveRefused(`a part of a name is longer than ${max.maxPartBytes} bytes`);
      }
    }
    return segments;
  };

  /** Creates the missing parents, refusing links and files among them. */
  const parents = async (segments: string[]): Promise<void> => {
    let prefix = '';
    for (let i = 0; i < segments.length - 1; i++) {
      prefix = i === 0 ? (segments[0] as string) : `${prefix}/${segments[i]}`;
      const node = model.get(prefix);
      if (node === undefined) {
        count();
        keep(prefix);
        await mkdir(join(dest, ...segments.slice(0, i + 1)), { mode: 0o755 });
        await chmod(join(dest, ...segments.slice(0, i + 1)), 0o755);
        model.set(prefix, { kind: 'dir', explicit: false });
      } else if (node.kind === 'link') {
        throw new ArchiveRefused(`the parent of ${segments.join('/').slice(0, 80)} is a link`);
      } else if (node.kind === 'file') {
        throw new ArchiveRefused(`the parent of ${segments.join('/').slice(0, 80)} is a file`);
      }
    }
  };

  let pending: Pax = {};
  let longName: string | undefined;
  let longLink: string | undefined;

  for (;;) {
    const block = await reader.exact(BLOCK);
    if (isZeroBlock(block)) {
      const second = await reader.exact(BLOCK);
      if (!isZeroBlock(second)) throw new ArchiveRefused('the end of the archive is malformed');
      if (!(await reader.restIsZero()))
        throw new ArchiveRefused('data after the end of the archive');
      break;
    }
    count();
    if (!checksumOk(block)) throw new ArchiveRefused('a header has a wrong checksum');
    const type = String.fromCharCode(block[156] as number);
    let size = number(block, 124, 136, 'a size');
    const mode = number(block, 100, 108, 'a mode');

    if (type === 'x' || type === 'g' || type === 'L' || type === 'K') {
      if (size > max.maxMetaBytes) {
        throw new ArchiveRefused(`a long-name header is larger than ${max.maxMetaBytes} bytes`);
      }
      const body = await reader.exact(size);
      await reader.skip((BLOCK - (size % BLOCK)) % BLOCK);
      if (type === 'x') pending = { ...pending, ...parsePax(body) };
      else if (type === 'g') parsePax(body);
      else {
        const end = body.indexOf(0);
        let text: string;
        try {
          text = UTF8.decode(end < 0 ? body : body.subarray(0, end));
        } catch {
          throw new ArchiveRefused('a name is not valid UTF-8');
        }
        if (type === 'L') longName = text;
        else longLink = text;
      }
      continue;
    }

    let raw = field(block, 0, 100);
    if (block.subarray(257, 263).equals(Buffer.from('ustar\0', 'latin1'))) {
      const prefix = field(block, 345, 500);
      if (prefix !== '') raw = `${prefix}/${raw}`;
    }
    if (longName !== undefined) raw = longName;
    if (pending.path !== undefined) raw = pending.path;
    let linkRaw = field(block, 157, 257);
    if (longLink !== undefined) linkRaw = longLink;
    if (pending.linkpath !== undefined) linkRaw = pending.linkpath;
    if (pending.size !== undefined) size = pending.size;
    pending = {};
    longName = undefined;
    longLink = undefined;

    if (type === '1') throw new ArchiveRefused(`a hard link: ${raw.slice(0, 80)}`);
    if (type !== '0' && type !== '\0' && type !== '5' && type !== '2') {
      throw new ArchiveRefused(
        `an entry of an unsupported type (${JSON.stringify(type)}): ${raw.slice(0, 80)}`,
      );
    }
    if (size > max.maxBytes) throw new ArchiveRefused(`a size past the limit: ${raw.slice(0, 80)}`);

    if (type === '5' || type === '2') {
      if (size !== 0) throw new ArchiveRefused(`a folder or link with data: ${raw.slice(0, 80)}`);
    }

    if (type === '5') {
      const segments = clean(raw, true);
      if (segments === null) {
        if (rootSeen) throw new ArchiveRefused('the root folder appears twice');
        rootSeen = true;
        continue;
      }
      await parents(segments);
      const key = segments.join('/');
      const existing = model.get(key);
      if (existing === undefined) {
        keep(key);
        await mkdir(join(dest, ...segments), { mode: 0o755 });
        await chmod(join(dest, ...segments), 0o755);
        model.set(key, { kind: 'dir', explicit: true });
      } else if (existing.kind === 'dir' && !existing.explicit) {
        existing.explicit = true;
      } else {
        throw new ArchiveRefused(`a repeated path: ${key.slice(0, 80)}`);
      }
      continue;
    }

    if (type === '2') {
      const segments = clean(raw, false);
      if (segments === null) throw new ArchiveRefused('a link in the place of the root folder');
      if (linkRaw === '') throw new ArchiveRefused(`a link with no target: ${raw.slice(0, 80)}`);
      if (linkRaw.includes('\0')) throw new ArchiveRefused('a link target has a NUL');
      if (linkRaw.length > max.maxPathChars || Buffer.byteLength(linkRaw) > max.maxPathBytes) {
        throw new ArchiveRefused('a link target is too long');
      }
      if (linkRaw.startsWith('/')) {
        throw new ArchiveRefused(`an absolute link target: ${linkRaw.slice(0, 80)}`);
      }
      await parents(segments);
      const key = segments.join('/');
      if (model.has(key)) throw new ArchiveRefused(`a repeated path: ${key.slice(0, 80)}`);
      keep(key);
      keep(linkRaw);
      model.set(key, { kind: 'link', target: linkRaw });
      links.push(key);
      continue;
    }

    // A regular file.
    const segments = clean(raw, false);
    if (segments === null) throw new ArchiveRefused('a file in the place of the root folder');
    await parents(segments);
    const key = segments.join('/');
    if (model.has(key)) throw new ArchiveRefused(`a repeated path: ${key.slice(0, 80)}`);
    keep(key);
    model.set(key, { kind: 'file' });
    const handle = await open(
      join(dest, ...segments),
      constants.O_CREAT | constants.O_EXCL | O_NOFOLLOW | constants.O_WRONLY,
      0o600,
    );
    try {
      await handle.chmod(mode & 0o111 ? 0o755 : 0o644);
      let left = size;
      while (left > 0) {
        const chunk = await reader.pull(Math.min(left, CHUNK));
        await writeAll(handle, chunk);
        left -= chunk.length;
      }
    } finally {
      await handle.close();
    }
    await reader.skip((BLOCK - (size % BLOCK)) % BLOCK);
  }

  if (Object.keys(pending).length > 0 || longName !== undefined || longLink !== undefined) {
    throw new ArchiveRefused('a long-name header with no entry after it');
  }

  // Every link is checked as part of the whole before the first one exists.
  const budget: Budget = { left: max.maxLinkSteps, sinceYield: 0 };
  for (const path of links)
    await validateLink(path, (model.get(path) as { target: string }).target, model, budget);
  for (const path of links) {
    await symlink((model.get(path) as { target: string }).target, join(dest, ...path.split('/')));
  }
  return { entries, bytes: reader.received };
}
