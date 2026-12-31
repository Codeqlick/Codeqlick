import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { slicePath } from './cgroup.ts';

describe('the slice in the cgroup tree', () => {
  it('nests by dash, as systemd does', () => {
    assert.equal(
      slicePath('/sys/fs/cgroup', 'codeqlick-apps.slice').replaceAll('\\', '/'),
      '/sys/fs/cgroup/codeqlick.slice/codeqlick-apps.slice',
    );
    assert.equal(slicePath('/c', 'one.slice').replaceAll('\\', '/'), '/c/one.slice');
    assert.equal(
      slicePath('/c', 'a-b-c.slice').replaceAll('\\', '/'),
      '/c/a.slice/a-b.slice/a-b-c.slice',
    );
  });
});
