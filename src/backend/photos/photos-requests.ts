import { mkdir, mkdtemp, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { Arguments, CommandMethod, Inspection } from "../../domain/photos/native-protocol";
import { validateRequest } from "../../engine/native/photosindex";
import { resolveGrantedFile, safeDocumentName, type LocalStore } from "../storage/local-store";
import type { PhotosCatalogStore } from "./photos-catalog";
import type { PhotosCatalogRecorder } from "./photos-catalog-recorder";

export interface PhotosRequestsOptions {
  /** The app profile; evidence images go into its `evidence` folder. */
  root: string;
  store: Pick<LocalStore, "document">;
  catalog: Pick<PhotosCatalogStore, "check">;
  recorder: Pick<PhotosCatalogRecorder, "record">;
  call(method: CommandMethod, args: Arguments): Promise<unknown>;
  /** `call` answers from the demo library, which writes no evidence. */
  demo: boolean;
  /** Demo run only: the demo library's own path for a document that was saved here. */
  demoDocument?(name: string, data: unknown): Promise<string>;
  /** Asks before originals move to Recently Deleted. Anything but an explicit yes is false. */
  confirmMove(): Promise<boolean>;
  /** Counts a queued request as active work. */
  track<T>(operation: () => Promise<T>): Promise<T>;
}

/**
 * Photos requests from the app window and the agent tools. They run one at a time (`status` does not wait),
 * and each may name only a document, a folder or an image that this session made or the user chose.
 */
export class PhotosRequests {
  private grants = new Set<string>();
  private imageGrants = new Set<string>();
  private destinations = new Set<string>();
  private demoDocuments = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private options: PhotosRequestsOptions) {}

  async request(method: unknown, args: unknown = {}) {
    const { root, store, catalog, recorder, call, demo, track } = this.options;
    validateRequest(method, args);
    const input = { ...(args as Arguments) };
    const work = async () => {
      for (const key of ["file", "decision", "plan"])
        if (input[key]) await resolveGrantedFile(input[key], this.grants);
      if (input.to && !this.destinations.has(input.to))
        throw new Error("Choose a destination directory first");
      if (method === "export.plan" || method === "move.plan") {
        // 저장된 목록으로 만든 계획은 현재 자산과 대조를 통과해야 한다.
        const decision = await (input.decision
          ? readFile(input.decision, "utf8")
          : Promise.reject(new Error("no decision file")))
          .then((text) => JSON.parse(text) as Record<string, unknown>)
          .catch(() => undefined);
        if (
          decision &&
          typeof decision.indexRunID === "string" &&
          Array.isArray(decision.includedAssetIDs)
        ) {
          const check = await catalog.check({
            indexRunId: decision.indexRunID,
            ...(typeof decision.groupID === "string"
              ? { groupId: decision.groupID }
              : {}),
            assetIds: decision.includedAssetIDs.filter(
              (id): id is string => typeof id === "string",
            ),
          });
          if (!check.allowed) throw new Error(check.message);
        }
      }
      if (method === "move.apply" && !(await this.options.confirmMove()))
        throw new Error("이동을 취소했어요.");
      if (method === "groups.inspect" && !demo) {
        const base = path.join(root, "evidence");
        await mkdir(base, { recursive: true, mode: 0o700 });
        input.output = await realpath(await mkdtemp(path.join(base, "page-")));
      }
      const sent = { ...input };
      for (const key of ["file", "decision", "plan"])
        if (this.demoDocuments.has(sent[key]))
          sent[key] = this.demoDocuments.get(sent[key])!;
      const result = await call(method, sent);
      await recorder.record(method, input, result);
      if (method === "groups.inspect" && !demo) {
        const inspection = result as Inspection;
        for (const sample of inspection.sampleFiles) {
          const resolved = await realpath(sample);
          if (!resolved.startsWith(input.output + path.sep))
            throw new Error("Evidence escaped output directory");
          this.imageGrants.add(resolved);
        }
      }
      if (method.endsWith(".apply"))
        await store.document(method.replace(".", "-") + "-receipt", result);
      return result;
    };
    if (method === "status") return work();
    const result = track(() => this.queue.then(work));
    this.queue = result.catch(() => {});
    return result;
  }

  async saveDocument(name: string, data: unknown) {
    safeDocumentName(name);
    const file = await this.options.store.document(name, data);
    await this.grantDocument(file, data);
    return file;
  }

  /** Reads a JSON file that the user chose, and lets later requests name it. */
  async openDocument(chosen: string) {
    const file = await realpath(chosen);
    const content = await readFile(file, "utf8");
    if (content.length > 1024 * 1024) throw new Error("Document too large");
    const data = JSON.parse(content);
    await this.grantDocument(file, data);
    return { path: file, data };
  }

  private async grantDocument(file: string, data: unknown) {
    this.grants.add(file);
    const { demoDocument } = this.options;
    if (demoDocument)
      this.demoDocuments.set(file, await demoDocument(path.basename(file), data));
  }

  /** Lets an export or a move write to a folder that the user chose. */
  allowDestination(folder: string) {
    this.destinations.add(folder);
  }

  async imageURL(file: string) {
    const resolved = await resolveGrantedFile(file, this.imageGrants);
    const image = await readFile(resolved);
    if (image.length > 20 * 1024 * 1024) throw new Error("Image too large");
    return `data:image/jpeg;base64,${image.toString("base64")}`;
  }
}
