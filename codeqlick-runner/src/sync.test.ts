import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { describe, it } from 'node:test';
import type { Api } from './api.ts';
import type { Definition } from './list.ts';
import type { Settings } from './settings.ts';
import type { Store } from './state.ts';
import type { Supervisor } from './supervisor.ts';
import { pause, SyncLoop } from './sync.ts';
import { definition, ID_B } from './testing/fixtures.ts';

function loop(options: { writeFails?: boolean; lists?: Definition[][] } = {}) {
  const held: Definition[][] = [];
  const reports: Array<{ error: string | null }> = [];
  const list = [definition()];
  const api = {
    sync: async (report: { error: string | null }) => {
      reports.push(report);
      return options.lists?.shift() ?? list;
    },
  } as unknown as Api;
  const supervisor = {
    retry: async () => undefined,
    hold: async (value: Definition[]) => void held.push(value),
    reconcileRoutes: async () => undefined,
    machineError: async () => null,
    instanceReports: async () => [],
  } as unknown as Supervisor;
  const store = {
    writeList: async () => {
      if (options.writeFails) throw new Error('no space left on device');
    },
  } as unknown as Store;
  const settings = {
    testOnly: [],
    workDir: tmpdirPath(),
    period: { syncMs: 5000 },
  } as unknown as Settings;
  return { loop: new SyncLoop(settings, api, supervisor, store), held, reports, list };
}

function tmpdirPath(): string {
  return process.platform === 'win32' ? 'C:\\' : '/';
}

describe('the sync loop', () => {
  it('holds the list, and so obeys a stop, even when the disk is full', async () => {
    const { loop: sync, held, reports, list } = loop({ writeFails: true });
    const error = console.error;
    console.error = () => undefined;
    try {
      await sync.tick();
      await sync.tick();
    } finally {
      console.error = error;
    }
    assert.equal(held.length, 2);
    assert.deepEqual(held[0], list);
    // The disk's error goes out with the next report.
    assert.match(reports[1]?.error ?? '', /cannot be kept on disk/);
  });

  it('stops reporting a disk error once what is held is what is on disk', async () => {
    const other = [definition({ id: ID_B, host: 'b.example.com' })];
    const first = [definition()];
    const { loop: sync, reports } = loop({ lists: [first, other, first, first] });
    // Written once, then the disk fails for the second list, then the first comes back.
    let fail = false;
    (sync as unknown as { store: { writeList: () => Promise<void> } }).store.writeList =
      async () => {
        if (fail) throw new Error('no space left on device');
      };
    const error = console.error;
    console.error = () => undefined;
    try {
      await sync.tick();
      fail = true;
      await sync.tick();
      await sync.tick();
      await sync.tick();
    } finally {
      console.error = error;
    }
    assert.match(reports[2]?.error ?? '', /cannot be kept/);
    assert.equal(reports[3]?.error, null);
  });

  it('leaves no listener on the signal after a pause', async () => {
    const controller = new AbortController();
    for (let i = 0; i < 50; i += 1) await pause(1, controller.signal);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });
});
