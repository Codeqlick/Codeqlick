import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { demultiplex, Docker, DockerError } from './docker.ts';

const frame = (stream: number, text: string) => {
  const body = Buffer.from(text);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
};

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void;

let server: Server;
let dir = '';
let socket = '';
let handler: Handler = (_req, res) => res.writeHead(404).end();
const seen: Array<{ method?: string; url?: string; body: string; type?: string }> = [];

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cq-docker-'));
  socket =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\cq-docker-test-${process.pid}`
      : join(dir, 'd.sock');
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      seen.push({ method: req.method, url: req.url, body, type: req.headers['content-type'] });
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
});
after(async () => {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
});

describe('Docker Engine API client', () => {
  it('puts the whole create body, variables with line breaks included, in a JSON body', async () => {
    handler = (_req, res) =>
      res.writeHead(201, { 'Content-Type': 'application/json' }).end('{"Id":"abc"}');
    const id = await new Docker(socket).create('cq-app-x', { Env: ['KEY=a\nb'], Image: 'node' });
    assert.equal(id, 'abc');
    const last = seen.at(-1);
    assert.match(last?.url ?? '', /^\/v1\.\d+\/containers\/create\?name=cq-app-x$/);
    assert.equal(last?.type, 'application/json');
    assert.deepEqual(JSON.parse(last?.body ?? ''), { Env: ['KEY=a\nb'], Image: 'node' });
  });

  it('answers null for a container or an image that is not there, and throws for other errors', async () => {
    handler = (_req, res) => res.writeHead(404).end('{"message":"No such container"}');
    const docker = new Docker(socket);
    assert.equal(await docker.inspect('x'), null);
    assert.equal(await docker.imageExists('node:1'), false);
    handler = (_req, res) => res.writeHead(500).end('{"message":"boom"}');
    await assert.rejects(docker.inspect('x'), (error: unknown) => {
      assert.ok(error instanceof DockerError);
      assert.equal(error.status, 500);
      assert.match(error.message, /boom/);
      return true;
    });
  });

  it('is a Docker error, not a crash, when nothing listens', async () => {
    await assert.rejects(new Docker(join(dir, 'missing.sock')).ping(), DockerError);
  });

  it('stops with the grace period and does not mind a container that is gone', async () => {
    const docker = new Docker(socket);
    for (const status of [204, 304, 404]) {
      handler = (_req, res) => res.writeHead(status).end();
      await docker.stop('c', 30);
    }
    assert.match(seen.at(-1)?.url ?? '', /\/containers\/c\/stop\?t=30$/);
    handler = (_req, res) => res.writeHead(500).end('{}');
    await assert.rejects(docker.stop('c', 30), DockerError);
  });

  it('removes with force and its volumes, and does not mind one that is gone', async () => {
    handler = (_req, res) => res.writeHead(404).end();
    await new Docker(socket).remove('c');
    assert.match(seen.at(-1)?.url ?? '', /\/containers\/c\?force=true&v=true$/);
  });

  it('refuses a pull whose stream reports an error', async () => {
    handler = (_req, res) =>
      res.writeHead(200).end('{"status":"Pulling"}\n{"error":"manifest unknown"}\n');
    await assert.rejects(new Docker(socket).pull('node:1'), /manifest unknown/);
    handler = (_req, res) => res.writeHead(200).end('{"status":"Pulling"}\n{"status":"Done"}\n');
    await new Docker(socket).pull('node:1');
  });

  it('reads the last output without ever reading more than it was told, asking for fewer lines', async () => {
    const tails: string[] = [];
    handler = (req, res) => {
      const tail = /tail=(\d+)/.exec(req.url ?? '')?.[1] ?? '';
      tails.push(tail);
      res.writeHead(200);
      // 100 lines are too many for the limit; 20 are not.
      res.end(frame(1, `${'x'.repeat(40)}\n`.repeat(tail === '100' ? 100 : 5)));
    };
    const text = await new Docker(socket).lastOutput('c', 1000);
    assert.deepEqual(tails, ['100', '20']);
    assert.equal(text, `${'x'.repeat(40)}\n`.repeat(5));
  });

  it('reads the memory in use without the page cache', async () => {
    handler = (_req, res) =>
      res
        .writeHead(200)
        .end(JSON.stringify({ memory_stats: { usage: 1000, stats: { inactive_file: 300 } } }));
    assert.equal(await new Docker(socket).memoryBytes('c'), 700);
    handler = (_req, res) => res.writeHead(200).end('{}');
    assert.equal(await new Docker(socket).memoryBytes('c'), null);
  });
});

describe('Docker output frames', () => {
  it('joins the frames of both streams and ignores a cut frame header', () => {
    const buffer = Buffer.concat([frame(1, 'out\n'), frame(2, 'err\n'), Buffer.from([1, 0, 0])]);
    assert.equal(demultiplex(buffer), 'out\nerr\n');
  });

  it('keeps what arrived of a frame that was cut', () => {
    const whole = frame(1, 'hello world');
    assert.equal(demultiplex(whole.subarray(0, 8 + 5)), 'hello');
  });
});
