interface Live {
  window: AbortController;
  demux: { dispose(): void };
  init: Promise<Uint8Array>;
}

/** Owns the lifetime before opening starts, including failed opens and sessions evicted while opening. */
export class Plays<T extends Live> {
  private entries = new Map<string, { ready: Promise<T>; controller: AbortController }>();

  get(key: string, create?: (controller: AbortController) => Promise<T>): Promise<T> {
    const cached = this.entries.get(key);
    if (cached) return cached.ready;
    if (!create) return Promise.reject(new Error('unknown play'));
    if (this.entries.size >= 8) this.drop(this.entries.keys().next().value as string);
    const controller = new AbortController();
    // Store before create runs: an opening play is already cancellable.
    const ready = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return create(controller);
    });
    this.entries.set(key, { ready, controller });
    const failed = () => {
      if (this.entries.get(key)?.ready === ready) this.drop(key);
    };
    void ready.then((s) => s.init.catch(failed), failed);
    return ready;
  }

  private drop(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.controller.abort();
    this.entries.delete(key);
    void entry.ready
      .then((s) => {
        s.window.abort();
        s.demux.dispose();
      })
      .catch(() => {});
  }

  clear(): void {
    for (const key of this.entries.keys()) this.drop(key);
  }
}
