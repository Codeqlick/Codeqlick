// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoundedRefresh } from './BoundedRefresh';

const refresh = vi.hoisted(() => vi.fn());
// The real router object is stable between renders.
const router = vi.hoisted(() => ({ current: null as null | { refresh: () => void } }));
vi.mock('next/navigation', () => ({
  useRouter: () => (router.current ??= { refresh }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const show = (active: boolean) =>
  act(() =>
    root.render(<BoundedRefresh active={active} slowText="slow" everyMs={1000} forMs={5000} />),
  );
const tick = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

describe('BoundedRefresh', () => {
  it('reads the page again every interval while active, and stops when it is not', async () => {
    show(true);
    await tick(3000);
    expect(refresh).toHaveBeenCalledTimes(3);
    show(false);
    await tick(3000);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('does nothing in a hidden tab', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    show(true);
    await tick(3000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('stops after the time is up and says it takes longer, in a live region', async () => {
    show(true);
    await tick(7000);
    const calls = refresh.mock.calls.length;
    expect(calls).toBeLessThanOrEqual(5);
    expect(container.querySelector('output')?.textContent).toBe('slow');
    await tick(5000);
    expect(refresh).toHaveBeenCalledTimes(calls);
  });

  it('says nothing while it is not active', async () => {
    show(false);
    await tick(10_000);
    expect(container.querySelector('output')?.textContent).toBe('');
  });
});
