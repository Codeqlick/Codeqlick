/**
 * The websites this process is taking down, so that a build of one that was still being prepared is
 * neither sent to the builder (which would publish it again) nor saved. Every path that removes a
 * managed site goes through `takeDown`; the API runs as a single instance.
 */
export class SiteTakedowns {
  private count = 0;
  private readonly running = new Map<string, Promise<void>>();
  private readonly done = new Map<string, number>();

  /** Taken when a build starts, before anything is read. */
  mark(): number {
    return this.count;
  }

  /** Whether the site is being taken down, or was after `mark`. */
  since(slug: string, mark: number): boolean {
    return this.running.has(slug) || (this.done.get(slug) ?? 0) > mark;
  }

  /** Waits for a removal under way, so that a build is not dropped for one that then fails. */
  async settled(slug: string): Promise<void> {
    await this.running.get(slug)?.catch(() => undefined);
  }

  /** Runs the removal; a failed one leaves the site as buildable as before. */
  async takeDown(slug: string, removal: () => Promise<void>): Promise<void> {
    const run = (async () => {
      await removal();
      this.done.set(slug, ++this.count);
    })();
    this.running.set(slug, run);
    try {
      await run;
    } finally {
      if (this.running.get(slug) === run) this.running.delete(slug);
    }
  }
}
