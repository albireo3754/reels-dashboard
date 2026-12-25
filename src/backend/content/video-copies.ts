import path from "node:path";
import type { GifConvertResult } from "../../domain/editing/gif-convert";
import { SLOWMO_DEFAULT_SPEED, type SlowmoJob } from "../../domain/editing/slowmo";
import type { ContentLibrary } from "./library";

export interface VideoCopiesOptions {
  content: Pick<ContentLibrary, "resolveMedia">;
  convertGif(input: unknown): Promise<GifConvertResult>;
  slowmo: {
    start(input: unknown): Promise<SlowmoJob>;
    wait(jobId: string): Promise<SlowmoJob>;
  };
  /** Each asks where to save and confirms replacing an existing file; nothing when it was cancelled. */
  chooseGif(defaultPath: string): Promise<string | null>;
  chooseSlowmo(defaultPath: string): Promise<string | null>;
}

const finiteNumber = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** Makes a GIF or a slow copy of a video that is linked to a card. The copy is not linked to the card. */
export class VideoCopies {
  constructor(private options: VideoCopiesOptions) {}

  async gif(id: string, file: string) {
    const source = await this.source(id, file, "GIF_SOURCE");
    const { dir, name } = path.parse(source);
    const chosen = await this.options.chooseGif(path.join(dir, `${name}.gif`));
    if (!chosen) return null;
    const outputPath = /\.gif$/i.test(chosen) ? chosen : `${chosen}.gif`;
    return this.options.convertGif({ sourcePath: source, outputPath, overwrite: true });
  }

  /** `settings` comes from the renderer; a value that is not a number is left to the default. */
  async slowmo(id: string, file: string, settings: unknown) {
    const source = await this.source(id, file, "SLOWMO_SOURCE");
    const given = (settings && typeof settings === "object" ? settings : {}) as { speed?: unknown; start?: unknown; end?: unknown };
    const speed = finiteNumber(given.speed) ?? SLOWMO_DEFAULT_SPEED;
    const { dir, name } = path.parse(source);
    const chosen = await this.options.chooseSlowmo(path.join(dir, `${name}-slow${Math.round(speed * 100)}.mov`));
    if (!chosen) return null;
    const outputPath = /\.(mov|mp4)$/i.test(chosen) ? chosen : `${chosen}.mov`;
    const job = await this.options.slowmo.start({
      sourcePath: source, outputPath, overwrite: true, speed,
      start: finiteNumber(given.start), end: finiteNumber(given.end),
    });
    return this.options.slowmo.wait(job.id);
  }

  private async source(id: string, file: string, code: string) {
    const checked = await this.options.content.resolveMedia(id, file);
    if (!checked.info.isFile()) throw new Error(`${code}: 영상 파일을 선택해주세요.`);
    return checked.path;
  }
}
