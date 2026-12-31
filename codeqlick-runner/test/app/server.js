// The test app of the integration tests: a plain Node server that tells what it can and cannot do
// inside the container. It runs in the stock node image, from /app.
const http = require('node:http');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const name = process.env.APP_NAME || 'app';
const delay = Number(process.env.START_DELAY_MS || 0);
const healthStatus = Number(process.env.HEALTH_STATUS || 200);

function tryWrite(path) {
  try {
    fs.writeFileSync(path, 'x');
    fs.unlinkSync(path);
    return 'ok';
  } catch (error) {
    return error.code || String(error);
  }
}

function status() {
  const out = {};
  for (const line of fs.readFileSync('/proc/self/status', 'utf8').split('\n')) {
    const [key, value] = line.split(':');
    if (['CapEff', 'CapPrm', 'CapBnd', 'NoNewPrivs'].includes(key)) out[key] = value.trim();
  }
  return out;
}

function read(path) {
  try {
    return fs.readFileSync(path, 'utf8').replaceAll('\0', ' ').trim();
  } catch (error) {
    return error.code || String(error);
  }
}

const handlers = {
  '/health': (_q, res) => res.writeHead(healthStatus).end('health'),
  '/': (_q, res) => res.end(`hello from ${name}`),
  '/version': (_q, res) => res.end(read('/proc/version')),
  '/file': (q, res) => res.end(read(q.get('path') || '/nope')),
  '/__cq_runner': (_q, res) => res.end(`the app's own ${name}`),
  '/inspect': (_q, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        uid: process.getuid(),
        gid: process.getgid(),
        groups: process.getgroups(),
        cwd: process.cwd(),
        env: {
          PORT: process.env.PORT,
          HOME: process.env.HOME,
          NODE_ENV: process.env.NODE_ENV,
          TINI_KILL_PROCESS_GROUP: process.env.TINI_KILL_PROCESS_GROUP,
          MULTI: process.env.MULTI,
        },
        status: status(),
        writes: {
          app: tryWrite('/app/x'),
          root: tryWrite('/x'),
          etc: tryWrite('/etc/x'),
          tmp: tryWrite('/tmp/x'),
        },
        pid1: read('/proc/1/cmdline'),
        pid: process.pid,
      }),
    );
  },
  // Fills /tmp until it refuses; says how many MB went in.
  '/fill-tmp': (_q, res) => {
    const chunk = Buffer.alloc(1024 * 1024, 1);
    let written = 0;
    try {
      for (let i = 0; i < 400; i += 1) {
        fs.appendFileSync('/tmp/fill', chunk);
        written += 1;
      }
    } catch (error) {
      res.end(JSON.stringify({ written, code: error.code }));
      return;
    }
    res.end(JSON.stringify({ written, code: null }));
  },
  // Takes memory and touches every page.
  '/alloc': (q, res) => {
    const total = Number(q.get('mb') || 0);
    const held = [];
    for (let i = 0; i < total; i += 1) held.push(Buffer.alloc(1024 * 1024, i % 255));
    res.end(`allocated ${held.length}`);
  },
  // Starts sleeping children until it cannot, and says how many.
  '/spawn': (q, res) => {
    const want = Number(q.get('n') || 0);
    const children = [];
    let failure = null;
    const done = () => {
      for (const child of children) child.kill('SIGKILL');
      res.end(JSON.stringify({ started: children.length, failure }));
    };
    let pending = 0;
    for (let i = 0; i < want; i += 1) {
      pending += 1;
      try {
        const child = spawn('sleep', ['30'], { stdio: 'ignore' });
        child.on('spawn', () => {
          children.push(child);
          if (--pending === 0) done();
        });
        child.on('error', (error) => {
          failure = error.code || String(error);
          if (--pending === 0) done();
        });
      } catch (error) {
        // Some kernels refuse in the call itself.
        failure = error.code || String(error);
        pending -= 1;
      }
    }
    if (pending === 0) done();
  },
  '/die': (q, res) => {
    res.end('bye');
    setTimeout(() => process.exit(Number(q.get('code') || 3)), 20);
  },
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const handler = handlers[url.pathname];
  if (!handler) return res.writeHead(404).end('not here');
  try {
    handler(url.searchParams, res);
  } catch (error) {
    res.writeHead(500).end(String(error));
  }
});

if (process.env.LOG_SIGNALS) {
  process.on('SIGTERM', () => {
    console.log(`SIGTERM ${name}`);
    process.exit(0);
  });
}
console.log(`${name} starting`);
setTimeout(() => server.listen(Number(process.env.PORT), '0.0.0.0'), delay);
