/**
 * Serializes tool calls that contend for one app-wide resource.
 *
 * Several MCP sessions share one app now, so two of them can call the same tool at the
 * same moment. Only tools that would otherwise interleave a check with the write that
 * depends on it, or fail with a "busy" error that is only an artifact of racing, are
 * locked. Each tool names its lock in its own record; this layer gets them as a table.
 */
export class KeyedLock {
  private tails = new Map<string, Promise<void>>();

  /** Runs `fn` after every earlier call with the same key has settled (FIFO). */
  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const tail = new Promise<void>((resolve) => (release = resolve));
    const chained = previous.then(() => tail);
    this.tails.set(key, chained);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === chained) this.tails.delete(key);
    }
  }
}

/** The key a call queues on, looked up in the caller's table; undefined runs it at once. */
export const toolLockKey = (table: Readonly<Record<string, string>>, name: string): string | undefined =>
  Object.hasOwn(table, name) ? table[name] : undefined;
