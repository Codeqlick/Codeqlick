import { describe, expect, it } from 'vitest';
import {
  readBlocklists,
  type BlocklistResolver,
  type BlocklistResolverFactory,
} from './cloud-surface-blocklists.js';

type Answer = string[] | string;

/** A factory whose resolver answers by the server it was set to: an array or an error code. */
function fake(answers: Record<string, Answer>) {
  const created: Array<{ server: string; options: unknown }> = [];
  const queries: Array<{ server: string; name: string }> = [];
  const factory: BlocklistResolverFactory = (options) => {
    let server = '';
    created.push({
      get server() {
        return server;
      },
      options,
    } as never);
    const resolver: BlocklistResolver = {
      setServers: (servers) => {
        server = servers[0]!;
      },
      resolve4: (name) => {
        queries.push({ server, name });
        const answer = answers[server];
        return typeof answer === 'string'
          ? Promise.reject(Object.assign(new Error(answer), { code: answer }))
          : Promise.resolve(answer ?? []);
      },
    };
    return resolver;
  };
  return { factory, created, queries };
}

const read = (answers: Record<string, Answer>, domain = 'a.com') => {
  const { factory } = fake(answers);
  return readBlocklists(domain, { resolverFactory: factory });
};

describe('readBlocklists: Cloudflare 1.1.1.2', () => {
  const cf = (answer: Answer) => read({ '1.1.1.2': answer, '9.9.9.9': ['1.2.3.4'] });

  it('is listed when the answer contains 0.0.0.0', async () => {
    expect((await cf(['0.0.0.0'])).cloudflare).toBe('listed');
    expect((await cf(['1.2.3.4', '0.0.0.0'])).cloudflare).toBe('listed');
  });

  it('is clear for other addresses, no data and NXDOMAIN', async () => {
    expect((await cf(['93.184.216.34'])).cloudflare).toBe('clear');
    expect((await cf('ENODATA')).cloudflare).toBe('clear');
    expect((await cf('ENOTFOUND')).cloudflare).toBe('clear');
  });

  it('is null for SERVFAIL, timeouts and anything else', async () => {
    expect((await cf('ESERVFAIL')).cloudflare).toBeNull();
    expect((await cf('ETIMEOUT')).cloudflare).toBeNull();
    expect((await cf('ECONNREFUSED')).cloudflare).toBeNull();
  });
});

describe('readBlocklists: Quad9', () => {
  const q9 = (filtered: Answer, unfiltered: Answer) =>
    read({ '1.1.1.2': [], '9.9.9.9': filtered, '9.9.9.10': unfiltered }).then((r) => r.quad9);

  it('is listed when the filtered one says NXDOMAIN and the unfiltered one answers or has no data', async () => {
    expect(await q9('ENOTFOUND', ['1.2.3.4'])).toBe('listed');
    expect(await q9('ENOTFOUND', 'ENODATA')).toBe('listed');
  });

  it('is clear when the filtered one answers or has no data, whatever the other does', async () => {
    expect(await q9(['1.2.3.4'], ['1.2.3.4'])).toBe('clear');
    expect(await q9('ENODATA', 'ENOTFOUND')).toBe('clear');
    expect(await q9(['1.2.3.4'], 'ETIMEOUT')).toBe('clear');
  });

  it('is clear when both say NXDOMAIN: the name does not exist', async () => {
    expect(await q9('ENOTFOUND', 'ENOTFOUND')).toBe('clear');
  });

  it('is null when the filtered one fails, or the unfiltered one fails after NXDOMAIN', async () => {
    expect(await q9('ETIMEOUT', ['1.2.3.4'])).toBeNull();
    expect(await q9('ESERVFAIL', 'ENOTFOUND')).toBeNull();
    expect(await q9('ENOTFOUND', 'ETIMEOUT')).toBeNull();
    expect(await q9('ENOTFOUND', 'ESERVFAIL')).toBeNull();
  });
});

describe('readBlocklists: requests', () => {
  it('asks the A record of the name, to the fixed servers, with a 5 s timeout and 2 tries', async () => {
    const { factory, created, queries } = fake({});
    await readBlocklists(' A.Com. ', { resolverFactory: factory });
    expect(queries.toSorted((a, b) => a.server.localeCompare(b.server))).toEqual([
      { server: '1.1.1.2', name: 'a.com' },
      { server: '9.9.9.10', name: 'a.com' },
      { server: '9.9.9.9', name: 'a.com' },
    ]);
    expect(created).toHaveLength(3);
    for (const resolver of created) expect(resolver.options).toEqual({ timeout: 5000, tries: 2 });
  });

  it('never throws when the resolver cannot be built', async () => {
    const result = await readBlocklists('a.com', {
      resolverFactory: () => {
        throw new Error('no dns');
      },
    });
    expect(result).toEqual({ cloudflare: null, quad9: null });
  });

  it('never queries for an empty name', async () => {
    const { factory, queries } = fake({});
    expect(await readBlocklists('  ', { resolverFactory: factory })).toEqual({
      cloudflare: null,
      quad9: null,
    });
    expect(queries).toEqual([]);
  });

  it('treats a timeout error as null', async () => {
    const result = await read({
      '1.1.1.2': 'ETIMEOUT',
      '9.9.9.9': 'ETIMEOUT',
      '9.9.9.10': 'ETIMEOUT',
    });
    expect(result).toEqual({ cloudflare: null, quad9: null });
  });
});
