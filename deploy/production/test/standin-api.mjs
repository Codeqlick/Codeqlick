// A stand-in for the API's runner routes, for the test of the apps' machine (apps-runner.sh): the same two
// routes and the same shapes as codeqlick-runner/test/support.ts, over HTTPS (the runner refuses plain http).
//
//   node standin-api.mjs CERT KEY ADDRESS DIR
//
// DIR holds what the test changes while it runs: `trusted` (the SHA-256 fingerprint of the token it accepts,
// as Admin -> Cloud holds it) and `app.on` (when it exists, the list has the test app; otherwise it is empty).
// It logs one line per call to DIR/calls.log: the route, the answer, never a token.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { gzipSync } from 'node:zlib';

const [cert, key, address, dir] = process.argv.slice(2);
if (!cert || !key || !address || !dir) throw new Error('usage: standin-api.mjs CERT KEY ADDRESS DIR');

const SERVER = `'use strict';
const http = require('node:http');
const since = new Date().toISOString();
http.createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  response.end('Codeqlick test app\\nnode ' + process.version + '\\nrunning since ' + since + '\\n');
}).listen(Number(process.env.PORT) || 3000);
process.on('SIGTERM', () => process.exit(0));
`;
const PACKAGE = '{ "name": "codeqlick-test-app", "private": true, "version": "1.0.0" }\n';

function octal(value, length) {
  return `${value.toString(8).padStart(length - 1, '0')}\0`;
}
function entry(name, data) {
  const header = Buffer.alloc(512);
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
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return Buffer.concat([header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}
const tar = Buffer.concat([
  entry('package.json', Buffer.from(PACKAGE)),
  entry('server.js', Buffer.from(SERVER)),
  Buffer.alloc(1024),
]);
const archive = gzipSync(tar);
const sha256 = createHash('sha256').update(archive).digest('hex');
const ID = '5e1f0a7c-2b9d-4c3e-8f61-0a1b2c3d4e5f';

const log = (line) => appendFileSync(`${dir}/calls.log`, `${new Date().toISOString()} ${line}\n`);
const trusted = () =>
  existsSync(`${dir}/trusted`) ? readFileSync(`${dir}/trusted`, 'utf8').trim().toLowerCase() : '';

createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const match = /^Bearer (cqr_[A-Za-z0-9_-]{32,128})$/.exec(req.headers.authorization ?? '');
    const fingerprint = match ? createHash('sha256').update(match[1]).digest('hex') : '';
    if (!fingerprint || fingerprint !== trusted()) {
      log(`${req.method} ${req.url} 401`);
      return void res.writeHead(401).end('{}');
    }
    if (req.method === 'POST' && req.url === '/v1/cloud/runner/sync') {
      const instances = existsSync(`${dir}/app.on`)
        ? [
            {
              id: ID,
              host: 'test-app.internal',
              nodeVersion: '24',
              startCommand: 'node server.js',
              healthPath: '/',
              memoryMb: 512,
              cpus: 1,
              pids: 256,
              env: {},
              artifact: { sha256, bytes: archive.length },
            },
          ]
        : [];
      log(`POST sync 200 (${instances.length} instance)`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return void res.end(JSON.stringify({ instances }));
    }
    if (req.method === 'GET' && req.url === `/v1/cloud/runner/instances/${ID}/artifact`) {
      log('GET artifact 200');
      res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': archive.length });
      return void res.end(archive);
    }
    log(`${req.method} ${req.url} 404`);
    res.writeHead(404).end('{}');
  });
}).listen(443, address, () => console.log('ready'));
