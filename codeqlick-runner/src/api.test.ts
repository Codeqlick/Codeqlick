import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Api, type Report, Unauthorized } from './api.ts';
import { AppFault } from './instance.ts';
import { InvalidList } from './list.ts';
import { rawInstance } from './testing/fixtures.ts';

let server: Server;
let base = '';
let handler: (req: IncomingMessage, res: ServerResponse, body: string) => void = () => undefined;
const headersSeen: Array<IncomingMessage['headers']> = [];

before(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      headersSeen.push(req.headers);
      handler(req, res, Buffer.concat(chunks).toString('utf8'));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const report: Report = {
  version: '0.1.0',
  startedAt: new Date().toISOString(),
  memoryFreeMb: 1000,
  diskFreeMb: 1000,
  error: null,
  instances: [],
};

describe('the sync call', () => {
  it('sends the report with the token and returns the validated list', async () => {
    let received = '';
    handler = (req, res, body) => {
      received = body;
      assert.equal(req.url, '/v1/cloud/runner/sync');
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ instances: [rawInstance({ unknownField: 1 })] }));
    };
    const list = await new Api(base, 'cqr_token').sync(report);
    assert.equal(list.length, 1);
    assert.deepEqual(JSON.parse(received), report);
    assert.equal(headersSeen.at(-1)?.authorization, 'Bearer cqr_token');
  });

  it('is Unauthorized on 401 and an ordinary error on anything else', async () => {
    handler = (_req, res) => res.writeHead(401).end('{}');
    await assert.rejects(new Api(base, 't').sync(report), Unauthorized);
    handler = (_req, res) => res.writeHead(429).end('{}');
    await assert.rejects(new Api(base, 't').sync(report), Unauthorized);
    for (const status of [404, 500, 503]) {
      handler = (_req, res) => res.writeHead(status).end('{}');
      await assert.rejects(new Api(base, 't').sync(report), (error: unknown) => {
        assert.ok(error instanceof Error && !(error instanceof Unauthorized));
        assert.match(error.message, new RegExp(String(status)));
        return true;
      });
    }
  });

  it('refuses an answer over 1 MB, announced or not, and one that is not valid as a whole', async () => {
    handler = (_req, res) =>
      res.writeHead(200).end(`{"instances":[],"pad":"${'x'.repeat(1_100_000)}"}`);
    await assert.rejects(new Api(base, 't').sync(report), /1 MB/);
    handler = (_req, res) => {
      res.writeHead(200, { 'Transfer-Encoding': 'chunked' });
      res.write('{"instances":[],"pad":"');
      res.end('x'.repeat(1_100_000));
    };
    await assert.rejects(new Api(base, 't').sync(report), /1 MB/);
    handler = (_req, res) => res.writeHead(200).end('{"instances":[{"id":"nope"}]}');
    await assert.rejects(new Api(base, 't').sync(report), InvalidList);
  });

  it('does not follow a redirect with the token', async () => {
    handler = (_req, res) => res.writeHead(302, { Location: 'http://127.0.0.1:1/' }).end();
    await assert.rejects(new Api(base, 't').sync(report));
  });
});

describe('the artifact download', () => {
  const body = Buffer.from('the artifact bytes');
  const announced = { sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length };
  const sink = () => {
    const got: Buffer[] = [];
    return {
      got,
      open: async () => ({ write: async (chunk: Uint8Array) => void got.push(Buffer.from(chunk)) }),
    };
  };
  const signal = new AbortController().signal;

  it('writes the file and checks the SHA-256', async () => {
    handler = (req, res) => {
      assert.equal(req.url, '/v1/cloud/runner/instances/abc/artifact');
      res.writeHead(200, { 'Content-Length': body.length }).end(body);
    };
    const { got, open } = sink();
    await new Api(base, 'tok').download('abc', announced, open, signal);
    assert.equal(Buffer.concat(got).toString(), body.toString());
  });

  it('is the artifact at fault when the hash is wrong (a complete download)', async () => {
    handler = (_req, res) => res.writeHead(200).end(Buffer.from('another artifact!!'));
    await assert.rejects(
      new Api(base, 't').download('a', announced, sink().open, signal),
      AppFault,
    );
  });

  it('is the artifact at fault when it is larger than announced, before and while reading', async () => {
    handler = (_req, res) => res.writeHead(200, { 'Content-Length': 1000 }).end(Buffer.alloc(1000));
    await assert.rejects(
      new Api(base, 't').download('a', announced, sink().open, signal),
      /larger than announced/,
    );
    handler = (_req, res) => {
      res.writeHead(200, { 'Transfer-Encoding': 'chunked' });
      res.end(Buffer.concat([body, body]));
    };
    await assert.rejects(
      new Api(base, 't').download('a', announced, sink().open, signal),
      AppFault,
    );
  });

  it('is the network when it is cut short (the API restarted), and for 404, 429 and 5xx', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Length': body.length });
      res.write(body.subarray(0, 5));
      setTimeout(() => res.destroy(), 10);
    };
    await assert.rejects(
      new Api(base, 't').download('a', announced, sink().open, signal),
      (error: unknown) => {
        assert.ok(error instanceof Error && !(error instanceof AppFault));
        return true;
      },
    );
    for (const status of [404, 429, 500, 502]) {
      handler = (_req, res) => res.writeHead(status).end();
      await assert.rejects(
        new Api(base, 't').download('a', announced, sink().open, signal),
        (error: unknown) => {
          assert.ok(
            error instanceof Error &&
              !(error instanceof AppFault) &&
              !(error instanceof Unauthorized),
          );
          return true;
        },
      );
    }
    handler = (_req, res) => res.writeHead(401).end();
    await assert.rejects(
      new Api(base, 't').download('a', announced, sink().open, signal),
      Unauthorized,
    );
  });

  it('is the network, not the artifact, when it ends cleanly with fewer bytes than announced', async () => {
    handler = (_req, res) =>
      res.writeHead(200, { 'Transfer-Encoding': 'chunked' }).end(body.subarray(0, 5));
    await assert.rejects(
      new Api(base, 't').download('a', announced, sink().open, signal),
      (error: unknown) => {
        assert.ok(error instanceof Error && !(error instanceof AppFault));
        assert.match(error.message, /ended after 5 of/);
        return true;
      },
    );
  });

  it('stops when cancelled', async () => {
    handler = () => undefined;
    const controller = new AbortController();
    const pending = new Api(base, 't').download('a', announced, sink().open, controller.signal);
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(pending);
  });
});
