import { spawn } from 'node:child_process';

/** Windows has no process groups: only there (development) the command alone is killed. */
const GROUPS = process.platform !== 'win32';

/**
 * Runs a command, sending its output to `onOutput`; resolves with its exit code once it and
 * whatever it started have closed their output. `signal` kills the whole group: `git fetch` leaves
 * the network to a child that keeps the output open, so killing git alone would wait for ever.
 */
export function run(
  command: string,
  args: string[],
  options: { cwd?: string; onOutput: (text: string) => void; signal?: AbortSignal },
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: GROUPS,
    });
    const kill = () => {
      if (child.pid === undefined) return;
      try {
        if (GROUPS) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
    };
    // A later abort must not reach a process number that is no longer ours.
    const release = () => options.signal?.removeEventListener('abort', kill);
    child.stdout.on('data', (data: Buffer) => options.onOutput(data.toString('utf8')));
    child.stderr.on('data', (data: Buffer) => options.onOutput(data.toString('utf8')));
    child.on('error', (error) => {
      release();
      reject(error);
    });
    child.on('close', (code) => {
      release();
      resolve(code ?? 1);
    });
    if (options.signal?.aborted) kill();
    else options.signal?.addEventListener('abort', kill, { once: true });
  });
}
