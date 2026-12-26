import { MuseClient, type ConnectOptions } from "muse-client";
import { loadCredentials, saveCredentials } from "muse-client/credentials";
import { museMessageLimit, type MuseResult } from "../../domain/workbench/muse-chat";

type Connect = (
  options: ConnectOptions,
) => Promise<Pick<MuseClient, "chat" | "close">>;

/** One turn at a time: connecting may rotate the device's refresh token. */
export class MuseChat {
  private active?: AbortController;

  constructor(
    private readonly directory?: string,
    private readonly connect: Connect = (options) =>
      MuseClient.connect(options),
  ) {}

  async paired() {
    return loadCredentials(this.directory).then(
      () => true,
      () => false,
    );
  }

  stop() {
    this.active?.abort();
  }

  async send(
    input: unknown,
    onReply: (text: string) => void,
  ): Promise<MuseResult> {
    if (
      typeof input !== "string" ||
      !input.trim() ||
      input.length > museMessageLimit
    )
      return "invalid";
    if (this.active) return "busy";
    const turn = new AbortController();
    this.active = turn;
    let client: Awaited<ReturnType<Connect>> | undefined;
    try {
      const credentials = await loadCredentials(this.directory).catch(
        () => null,
      );
      if (!credentials) return "unpaired";
      turn.signal.throwIfAborted();
      client = await this.connect({
        credentials,
        onCredentials: (next) => saveCredentials(next, this.directory),
      });
      turn.signal.throwIfAborted();
      // Each reply replaces its own snapshot. Never forward the raw subscription.
      const replies = new Map<string, string>();
      for await (const event of client.chat(input.trim(), {
        signal: turn.signal,
      })) {
        turn.signal.throwIfAborted();
        if (event.type !== "reply" || !event.bound) continue;
        replies.set(event.messageId, event.text);
        onReply([...replies.values()].join("\n\n"));
      }
      if (turn.signal.aborted) return "stopped";
      return [...replies.values()].some((text) => text.trim())
        ? "complete"
        : "interrupted";
    } catch {
      // An interrupted request may already have reached Muse. Never retry it.
      if (turn.signal.aborted) return "stopped";
      return client ? "interrupted" : "offline";
    } finally {
      this.active = undefined;
      client?.close();
    }
  }
}
