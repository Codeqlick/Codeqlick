import { gzipSync } from 'node:zlib';

/** A tiny tar builder for tests: it can write what a good tool never would. */

export interface HeaderSpec {
  /** Written as given (at most 100 bytes). */
  name: string | Buffer;
  /** The type flag character; default `0`. */
  type?: string;
  mode?: number;
  /** The size field; default the length of the body. */
  size?: number;
  /** A raw 12-byte size field (for base-256 and invalid numbers). */
  sizeField?: Buffer;
  linkname?: string;
  prefix?: string;
  /** `ustar` (POSIX, default), `gnu` or `none`. */
  magic?: 'ustar' | 'gnu' | 'none';
  /** Write a checksum that does not match. */
  badChecksum?: boolean;
}

function put(block: Buffer, text: string | Buffer, at: number, max: number): void {
  const bytes = typeof text === 'string' ? Buffer.from(text, 'utf8') : text;
  if (bytes.length > max) throw new Error(`field too long: ${bytes.length} > ${max}`);
  bytes.copy(block, at);
}

function octal(value: number, width: number): string {
  return `${value.toString(8).padStart(width - 1, '0')}\0`;
}

export function header(spec: HeaderSpec, bodyLength = 0): Buffer {
  const block = Buffer.alloc(512);
  put(block, spec.name, 0, 100);
  put(block, octal(spec.mode ?? 0o644, 8), 100, 8);
  put(block, octal(0, 8), 108, 8);
  put(block, octal(0, 8), 116, 8);
  if (spec.sizeField) spec.sizeField.copy(block, 124);
  else put(block, octal(spec.size ?? bodyLength, 12), 124, 12);
  put(block, octal(0, 12), 136, 12);
  block.fill(0x20, 148, 156);
  block[156] = (spec.type ?? '0').charCodeAt(0);
  if (spec.linkname) put(block, spec.linkname, 157, 100);
  const magic = spec.magic ?? 'ustar';
  if (magic === 'ustar') {
    put(block, 'ustar\0', 257, 6);
    put(block, '00', 263, 2);
  } else if (magic === 'gnu') {
    put(block, 'ustar  \0', 257, 8);
  }
  if (spec.prefix) put(block, spec.prefix, 345, 155);
  let sum = 0;
  for (const byte of block) sum += byte;
  if (spec.badChecksum) sum += 1;
  put(block, `${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  return block;
}

function padded(body: Buffer): Buffer {
  const pad = (512 - (body.length % 512)) % 512;
  return pad === 0 ? body : Buffer.concat([body, Buffer.alloc(pad)]);
}

/** A header plus its body padded to the block size. */
export function entry(spec: HeaderSpec, body: Buffer | string = Buffer.alloc(0)): Buffer {
  const data = typeof body === 'string' ? Buffer.from(body) : body;
  return Buffer.concat([header(spec, data.length), padded(data)]);
}

export const file = (name: string, body: Buffer | string = '', mode = 0o644): Buffer =>
  entry({ name, mode }, body);
export const dir = (name: string): Buffer => entry({ name, type: '5', mode: 0o755 });
export const symlinkEntry = (name: string, target: string): Buffer =>
  entry({ name, type: '2', linkname: target, mode: 0o777 });
export const hardlink = (name: string, target: string): Buffer =>
  entry({ name, type: '1', linkname: target });

/** One pax record: the length counts its own digits. */
export function paxRecord(key: string, value: string): string {
  const rest = ` ${key}=${value}\n`;
  const restBytes = Buffer.byteLength(rest);
  let length = restBytes + 1;
  while (String(length).length + restBytes !== length) length = String(length).length + restBytes;
  return `${length}${rest}`;
}

/** A pax header (`x` for the next entry, `g` for all) with a raw body. */
export function paxRaw(body: Buffer | string, type: 'x' | 'g' = 'x'): Buffer {
  return entry({ name: 'PaxHeader/x', type }, body);
}

export function pax(records: Record<string, string>, type: 'x' | 'g' = 'x'): Buffer {
  return paxRaw(
    Object.entries(records)
      .map(([key, value]) => paxRecord(key, value))
      .join(''),
    type,
  );
}

/** GNU long name (`L`) or long link (`K`) header. */
export function gnuLong(kind: 'L' | 'K', value: string | Buffer): Buffer {
  const text = typeof value === 'string' ? Buffer.from(value) : value;
  return entry(
    { name: '././@LongLink', type: kind, magic: 'gnu' },
    Buffer.concat([text, Buffer.alloc(1)]),
  );
}

export const END = Buffer.alloc(1024);

/** The parts, then the end-of-archive blocks (unless `end` is false). */
export function tar(parts: Buffer[], end = true): Buffer {
  return Buffer.concat(end ? [...parts, END] : parts);
}

export const gz = (data: Buffer): Buffer => gzipSync(data);

/** The bytes as an async source of chunks of `size`, like a download. */
export async function* chunked(data: Buffer, size = 1000): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < data.length; at += size) yield data.subarray(at, at + size);
}
