// The slice of Bun's own modules this folder uses, so the repository's TypeScript can check it
// (npx tsc -p pipelines/blog-outreach-bun) without adding @types/bun to the app's dependencies.
declare module "bun:sqlite" {
  type Binding = string | number | bigint | boolean | null | Uint8Array;
  export class Statement {
    run(...params: Binding[]): { changes: number; lastInsertRowid: number | bigint };
    get(...params: Binding[]): unknown;
    all(...params: Binding[]): unknown[];
  }
  export class Database {
    constructor(filename?: string, options?: { readonly?: boolean; create?: boolean; readwrite?: boolean });
    run(sql: string, ...params: Binding[]): void;
    query(sql: string): Statement;
    close(): void;
  }
}

declare module "bun:test" {
  type Body = () => unknown | Promise<unknown>;
  interface Matchers {
    not: Matchers;
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeNull(): void;
    toContain(expected: unknown): void;
    toThrow(expected?: unknown): void;
    toBeInstanceOf(expected: unknown): void;
    toBeUndefined(): void;
    toStartWith(expected: string): void;
    toEndWith(expected: string): void;
  }
  interface Test {
    (name: string, body: Body, timeout?: number): void;
    skipIf(condition: boolean): (name: string, body: Body, timeout?: number) => void;
  }
  export const test: Test;
  export function beforeEach(body: Body): void;
  export function afterEach(body: Body): void;
  export const expect: ((actual: unknown) => Matchers) & { objectContaining(expected: Record<string, unknown>): unknown };
}

interface ImportMeta {
  /** Bun: the folder of the current file. */
  readonly dir: string;
}
