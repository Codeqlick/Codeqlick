import { join } from 'node:path';

/**
 * Where systemd puts a slice in the cgroup tree: a dash in a slice's name is a level, so
 * `codeqlick-apps.slice` is `codeqlick.slice/codeqlick-apps.slice`.
 */
export function slicePath(root: string, slice: string): string {
  const base = slice.endsWith('.slice') ? slice.slice(0, -'.slice'.length) : slice;
  const parts = base.split('-').filter(Boolean);
  const levels = parts.map((_, index) => `${parts.slice(0, index + 1).join('-')}.slice`);
  return join(root, ...levels);
}
