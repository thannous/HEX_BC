/** Web Locks with exclusive grants in request order, granted asynchronously as browsers do. */
export class FakeLocks {
  private held = new Set<string>();
  private queue: Array<{ name: string; callback: () => Promise<void>; resolve(): void; reject(error: unknown): void; signal?: AbortSignal }> = [];
  request(name: string, options: { signal?: AbortSignal }, callback: () => Promise<void>) {
    return new Promise<void>((resolve, reject) => {
      const entry = { name, callback, resolve, reject, signal: options.signal };
      options.signal?.addEventListener("abort", () => {
        const index = this.queue.indexOf(entry);
        if (index < 0) return;
        this.queue.splice(index, 1);
        reject(new DOMException("Aborted", "AbortError"));
      });
      this.queue.push(entry);
      void Promise.resolve().then(() => this.grant());
    });
  }
  private grant() {
    for (const entry of [...this.queue]) {
      if (this.held.has(entry.name)) continue;
      this.queue.splice(this.queue.indexOf(entry), 1);
      this.held.add(entry.name);
      void entry.callback().then(() => {
        this.held.delete(entry.name);
        entry.resolve();
        this.grant();
      });
    }
  }
}

/** A BroadcastChannel that delivers each message to the other channels of its name, asynchronously. */
export const channels = new Set<FakeChannel>();
export class FakeChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(private readonly name: string) {
    channels.add(this);
  }
  postMessage(data: unknown) {
    for (const other of channels) {
      if (other === this || other.name !== this.name) continue;
      const copy = structuredClone(data);
      void Promise.resolve().then(() => other.onmessage?.(new MessageEvent("message", { data: copy })));
    }
  }
  close() {
    channels.delete(this);
  }
}

