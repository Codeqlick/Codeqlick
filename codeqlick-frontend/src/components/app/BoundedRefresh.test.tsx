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

  it('starts the wait again when what it waits for changes, and forgets it was slow', async () => {
    const view = (key: string) =>
      act(() =>
        root.render(
          <BoundedRefresh active slowText="slow" everyMs={1000} forMs={5000} restartKey={key} />,
        ),
      );
    view('a');
    await tick(7000);
    expect(container.querySelector('output')?.textContent).toBe('slow');
    const calls = refresh.mock.calls.length;
    view('b');
    expect(container.querySelector('output')?.textContent).toBe('');
    await tick(2000);
    expect(refresh.mock.calls.length).toBe(calls + 2);
  });

  it('forgets it was slow when it stops being active', async () => {
    show(true);
    await tick(7000);
    show(false);
    show(true);
    expect(container.querySelector('output')?.textContent).toBe('');
  });

  it('never refreshes for longer than the total limit, however often the wait restarts', async () => {
    const view = (key: string) =>
      act(() =>
        root.render(
          <BoundedRefresh
            active
            slowText="slow"
            everyMs={1000}
            forMs={5000}
            restartKey={key}
            maxTotalMs={8000}
          />,
        ),
      );
    view('a');
    await tick(4000);
    view('b');
    await tick(4000);
    view('c');
    await tick(1000);
    const calls = refresh.mock.calls.length;
    await tick(10_000);
    expect(refresh.mock.calls.length).toBe(calls);
    expect(container.querySelector('output')?.textContent).toBe('slow');
  });

  it('counts only the time spent refreshing towards the limit, not the time in between', async () => {
    const view = (active: boolean) =>
      act(async () =>
        root.render(
          <BoundedRefresh
            active={active}
            slowText="slow"
            everyMs={1000}
            forMs={5000}
            maxTotalMs={8000}
          />,
        ),
      );
    await view(true);
    await tick(2000);
    await view(false);
    await tick(60_000);
    refresh.mockClear();
    await view(true);
    await tick(3000);
    expect(refresh.mock.calls.length).toBe(3);
    expect(container.querySelector('output')?.textContent).toBe('');
  });
});
