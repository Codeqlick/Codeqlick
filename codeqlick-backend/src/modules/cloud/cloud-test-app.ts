import { createHash } from 'node:crypto';

/**
 * The test app of the apps' runner (architecture 8.5, slice 2): a server of a few lines, with no
 * dependencies, whose `tar.gz` the API makes itself. It answers its Node version and since when
 * it runs. The archive is deterministic (fixed times, order and owners, and a gzip written
 * by hand with stored blocks, so that no version of zlib is involved), so its SHA-256 is the same between calls, restarts and machines.
 */

const SERVER = `'use strict';
const http = require('node:http');

const since = new Date().toISOString();
const server = http.createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  response.end('Codeqlick test app\\nnode ' + process.version + '\\nrunning since ' + since + '\\n');
});

server.listen(Number(process.env.PORT) || 3000);

process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
});
`;

const PACKAGE = `{
  "name": "codeqlick-test-app",
  "private": true,
  "version": "1.0.0",
  "scripts": { "start": "node server.js" }
}
`;

export const TEST_APP_HOST = 'test-app.internal';

/** What the runner is told to run, besides the artifact. */
export const TEST_APP_DEFINITION = {
  host: TEST_APP_HOST,
  nodeVersion: '24',
  startCommand: 'node server.js',
  healthPath: '/',
  memoryMb: 512,
  cpus: 1,
  pids: 256,
  env: {} as Record<string, string>,
} as const;

const BLOCK = 512;

function octal(value: number, length: number): string {
  return `${value.toString(8).padStart(length - 1, '0')}\0`;
}

/** A plain ustar header and the data of one regular file, mode 0644, owned by root, time 0. */
function entry(name: string, data: Buffer): Buffer {
  const header = Buffer.alloc(BLOCK);
  header.write(name, 0, 100, 'utf8');
  header.write(octal(0o644, 8), 100, 'ascii');
  header.write(octal(0, 8), 108, 'ascii');
  header.write(octal(0, 8), 116, 'ascii');
  header.write(octal(data.length, 12), 124, 'ascii');
  header.write(octal(0, 12), 136, 'ascii');
  header.fill(0x20, 148, 156);
  header.write('0', 156, 'ascii');
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  header.write(octal(0, 8), 329, 'ascii');
  header.write(octal(0, 8), 337, 'ascii');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  const padding = Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK);
  return Buffer.concat([header, data, padding]);
}

export interface TestAppArtifact {
  bytes: Buffer;
  sha256: string;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A gzip member (RFC 1952) holding `data` in stored deflate blocks (RFC 1951): no compression. */
export function gzipStored(data: Buffer): Buffer {
  // Magic, deflate, no flags, time 0, no extra flags, "Unix".
  const header = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0, 0, 0, 0, 0x00, 0x03]);
  const blocks: Buffer[] = [];
  const last = Math.max(0, Math.ceil(data.length / 0xffff) - 1);
  for (let i = 0; i <= last; i += 1) {
    const chunk = data.subarray(i * 0xffff, (i + 1) * 0xffff);
    const block = Buffer.alloc(5);
    block[0] = i === last ? 1 : 0;
    block.writeUInt16LE(chunk.length, 1);
    block.writeUInt16LE(~chunk.length & 0xffff, 3);
    blocks.push(block, chunk);
  }
  const footer = Buffer.alloc(8);
  footer.writeUInt32LE(crc32(data), 0);
  footer.writeUInt32LE(data.length >>> 0, 4);
  return Buffer.concat([header, ...blocks, footer]);
}

let cached: TestAppArtifact | undefined;

/** The archive and its SHA-256, made once. */
export function testAppArtifact(): TestAppArtifact {
  if (cached) return cached;
  const tar = Buffer.concat([
    entry('package.json', Buffer.from(PACKAGE, 'utf8')),
    entry('server.js', Buffer.from(SERVER, 'utf8')),
    Buffer.alloc(BLOCK * 2),
  ]);
  const bytes = gzipStored(tar);
  cached = { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
  return cached;
}
