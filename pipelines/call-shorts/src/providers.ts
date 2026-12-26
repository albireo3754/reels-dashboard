// 라이브 API 호출은 키가 없어 이 저장소에서 검증되지 않았습니다. 요청 형식은 2026-11 공식 문서 기준입니다.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createAnthropicClient, createOpenAIClient, extractSdkErrorInfo } from "../../../src/engine/llm/llm-sdk.js";
import {
  CODEX_ENV,
  cliBinaryFor,
  cliEnvironment,
  roleTools,
  runCliProcess,
  textRoute,
  type CliResult,
  type CliRunner,
  type TextRole,
} from "./cli-sessions.js";
import type { Config } from "./config.js";
import { ConfigError, ProviderError } from "./errors.js";
import { renderDoodleCut } from "./doodle.js";

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent";

function wrapSdkError(provider: string, error: unknown): never {
  if (error instanceof ProviderError || error instanceof ConfigError) throw error;
  const { status } = extractSdkErrorInfo(error);
  if (status !== undefined) {
    throw new ProviderError(`${provider} API 오류 HTTP ${status}: ${String((error as Error)?.message ?? "").slice(0, 600)}`);
  }
  if ((error as Error)?.name === "AbortError" || (error as Error)?.name === "APIConnectionTimeoutError") {
    throw new ProviderError(`${provider} API 시간 초과`);
  }
  throw new ProviderError(`${provider} API 연결 실패: ${(error as Error)?.message ?? String(error)}`);
}

export interface JsonRequest {
  payload?: unknown;
  headers?: Record<string, string>;
  method?: string;
  timeoutMs?: number;
  provider?: string;
}

export async function postJson<T = Record<string, unknown>>(url: string, request: JsonRequest = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? 180_000);
  try {
    const response = await fetch(url, {
      method: request.method ?? (request.payload === undefined ? "GET" : "POST"),
      headers: {
        "Content-Type": "application/json",
        ...(request.headers ?? {}),
      },
      body: request.payload === undefined ? undefined : JSON.stringify(request.payload),
      signal: controller.signal,
    });
    const body = await response.text();
    if (!response.ok) {
      throw new ProviderError(`${request.provider ?? "api"} API 오류 HTTP ${response.status}: ${body.slice(0, 600)}`);
    }
    try {
      return JSON.parse(body) as T;
    } catch {
      throw new ProviderError(`${request.provider ?? "api"} 응답이 JSON이 아닙니다: ${body.slice(0, 300)}`);
    }
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if ((error as Error).name === "AbortError") {
      throw new ProviderError(`${request.provider ?? "api"} API 시간 초과`);
    }
    throw new ProviderError(`${request.provider ?? "api"} API 연결 실패: ${(error as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

export function stripFence(text: string): string {
  let value = (text ?? "").trim();
  if (value.startsWith("```")) {
    const lines = value.split("\n").slice(1);
    if (lines.at(-1)?.trim().startsWith("```")) lines.pop();
    value = lines.join("\n");
  }
  return value.trim();
}

export interface TextRequest {
  prompt: string;
  system?: string;
  maxTokens?: number;
  schema?: Record<string, unknown> | null;
  temperature?: number;
}

export interface TextClient {
  name: string;
  complete(request: TextRequest): Promise<string>;
  /** false 면 API 종량 과금이 없는 로컬 CLI 세션입니다(예산 상한을 소모하지 않음). */
  billable?: boolean;
  /** mock/테스트에서 프롬프트를 검사할 수 있게 호출 기록을 남깁니다. */
  calls?: TextRequest[];
}

export async function callAnthropic(config: Config, request: TextRequest): Promise<string> {
  if (!config.anthropicApiKey) throw new ConfigError("ANTHROPIC_API_KEY가 필요합니다 (.env).");
  const client = createAnthropicClient({ apiKey: config.anthropicApiKey, timeoutMs: 180_000 });
  try {
    const data = await client.messages.create({
      model: config.claudeModel,
      max_tokens: request.maxTokens ?? 4000,
      temperature: request.temperature ?? 0.7,
      messages: [{ role: "user", content: request.prompt }],
      ...(request.system ? { system: request.system } : {}),
      ...(request.schema
        ? {
            tools: [{ name: "emit_json", description: "요청한 스키마의 JSON을 출력합니다.", input_schema: request.schema as { type: "object"; [key: string]: unknown } }],
            tool_choice: { type: "tool" as const, name: "emit_json" },
          }
        : {}),
    });
    const chunks: string[] = [];
    for (const block of data.content ?? []) {
      if (block.type === "text") chunks.push(String(block.text ?? ""));
      if (block.type === "tool_use") chunks.push(JSON.stringify(block.input ?? {}));
    }
    if (!chunks.length) throw new ProviderError("anthropic 응답이 비었습니다.");
    return stripFence(chunks.join("\n"));
  } catch (error) {
    wrapSdkError("anthropic", error);
  }
}

/**
 * gpt-5 · o1/o3/o4 계열(reasoning 모델)은 `temperature` 를 거부합니다(HTTP 400).
 * 요청 payload 에서 아예 빼야 합니다.
 */
export function omitsTemperature(model: string): boolean {
  const name = (model ?? "").trim().toLowerCase().replace(/^[a-z-]+\//, "");
  return /^gpt-5/.test(name) || /^o\d/.test(name);
}

export async function callOpenAI(config: Config, request: TextRequest): Promise<string> {
  if (!config.openaiApiKey) throw new ConfigError("OPENAI_API_KEY가 필요합니다 (.env).");
  const messages: Array<{ role: "system" | "user"; content: string }> = [];
  if (request.system) messages.push({ role: "system", content: request.system });
  messages.push({ role: "user", content: request.prompt });
  const client = createOpenAIClient({ apiKey: config.openaiApiKey, timeoutMs: 180_000 });
  try {
    const data = await client.chat.completions.create({
      model: config.gptModel,
      messages,
      max_completion_tokens: request.maxTokens ?? 4000,
      ...(!omitsTemperature(config.gptModel) ? { temperature: request.temperature ?? 0.4 } : {}),
      ...(request.schema
        ? {
            response_format: {
              type: "json_schema" as const,
              json_schema: { name: "episode", strict: true, schema: request.schema },
            },
          }
        : {}),
    });
    const content = data.choices?.[0]?.message?.content as string | Array<{ text?: string }> | null | undefined;
    if (content === undefined || content === null) throw new ProviderError("openai 응답 형식이 예상과 다릅니다.");
    const text = Array.isArray(content) ? content.map((part) => part.text ?? "").join("") : content;
    return stripFence(text);
  } catch (error) {
    wrapSdkError("openai", error);
  }
}

export async function callGemini(config: Config, payload: unknown, model: string, timeoutMs = 300_000): Promise<string> {
  if (!config.geminiApiKey) throw new ConfigError("GEMINI_API_KEY가 필요합니다 (.env).");
  const url = `${GEMINI_URL.replace("{model}", model)}?key=${config.geminiApiKey}`;
  const data = await postJson<{ candidates?: Array<{ content?: { parts?: Array<Record<string, unknown>> } }> }>(url, {
    payload,
    timeoutMs,
    provider: "gemini",
  });
  let text = "";
  for (const candidate of data.candidates ?? []) {
    for (const part of candidate.content?.parts ?? []) text += String(part.text ?? "");
  }
  return stripFence(text);
}

export interface CliClientDeps {
  env?: NodeJS.ProcessEnv;
  runner?: CliRunner;
  /** 바이너리를 직접 지정합니다(테스트·CLAUDE_CLI_BIN 대체). */
  binary?: string | null;
}

const CLI_STDIN_INSTRUCTION = "stdin 으로 받은 지시를 그대로 수행한다. 도구를 쓰지 않고 요청된 출력(JSON 또는 마크다운)만 낸다.";

function cliPrompt(request: TextRequest): string {
  const sections: string[] = [];
  if (request.system) sections.push(`[시스템]\n${request.system}`);
  sections.push(`[지시]\n${request.prompt}`);
  if (request.schema) {
    sections.push(
      `[출력 JSON 스키마]\n${JSON.stringify(request.schema, null, 2)}\n위 스키마를 만족하는 JSON 객체 하나만 출력한다. 설명·코드펜스는 쓰지 않는다.`,
    );
  }
  return sections.join("\n\n");
}

function cliFailure(tool: string, result: CliResult, timeoutSec: number) {
  if (result.timedOut) {
    return new ProviderError(`${tool} CLI 가 ${timeoutSec}초 안에 끝나지 않았습니다.`, {
      hint: "LLM_CLI_TIMEOUT_SEC 를 늘리거나 전사문을 줄이세요.",
    });
  }
  const detail = (result.stderr.trim() || result.error || "출력 없음").slice(0, 600);
  return new ProviderError(`${tool} CLI 종료 코드 ${result.code ?? "없음"}: ${detail}`, {
    hint: `${tool} CLI 에 로그인돼 있는지 확인하세요.`,
  });
}

function requireBinary(config: Config, role: TextRole, deps: CliClientDeps): string {
  const binary = deps.binary ?? cliBinaryFor(config, role, deps.env ?? process.env);
  if (binary) return binary;
  const tools = roleTools(role);
  throw new ConfigError(`${tools.cli} CLI 를 찾지 못했습니다.`, {
    hint: `${tools.cli} 를 설치·로그인하거나 ${tools.cliBinName} 에 경로를 지정하세요. LLM_BACKEND=api 로 REST API 를 쓰는 방법도 있습니다.`,
  });
}

/**
 * `claude -p` 단발 실행. 응답은 `--output-format json` 의 `{result}` 문자열이고,
 * 실패는 종료 코드나 `is_error` 로 보고됩니다(2026-11 레포 autopilot 경로와 같은 형식).
 */
export class ClaudeCliClient implements TextClient {
  readonly name = "claude-cli";
  readonly billable = false;

  constructor(
    private readonly config: Config,
    private readonly deps: CliClientDeps = {},
  ) {}

  async complete(request: TextRequest): Promise<string> {
    const binary = requireBinary(this.config, "planner", this.deps);
    const args = ["-p", "--output-format", "json", "--strict-mcp-config"];
    if (this.config.claudeCliModel) args.push("--model", this.config.claudeCliModel);
    const result = await (this.deps.runner ?? runCliProcess)({
      file: binary,
      args,
      stdin: cliPrompt(request),
      env: cliEnvironment(this.deps.env ?? process.env),
      cwd: this.config.projectsDir,
      timeoutMs: this.config.llmCliTimeoutSec * 1000,
    });
    if (result.code !== 0 || result.timedOut) throw cliFailure("claude", result, this.config.llmCliTimeoutSec);

    let payload: { result?: unknown; is_error?: unknown; subtype?: unknown };
    try {
      payload = JSON.parse(result.stdout.trim()) as typeof payload;
    } catch {
      throw new ProviderError(`claude CLI 출력이 JSON 이 아닙니다: ${result.stdout.trim().slice(0, 300)}`);
    }
    if (payload.is_error === true || (typeof payload.subtype === "string" && payload.subtype !== "success")) {
      throw new ProviderError(`claude CLI 가 실패를 보고했습니다: ${String(payload.result ?? payload.subtype ?? "").slice(0, 300)}`);
    }
    if (typeof payload.result !== "string" || !payload.result.trim()) {
      throw new ProviderError("claude CLI 응답에 result 문자열이 없습니다.");
    }
    return stripFence(payload.result);
  }
}

function lastAgentMessage(stdout: string): string {
  let text = "";
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    let event: { type?: unknown; item?: { type?: unknown; text?: unknown } };
    try {
      event = JSON.parse(line) as typeof event;
    } catch {
      continue;
    }
    if (event.item?.type === "agent_message" && typeof event.item.text === "string") text = event.item.text;
  }
  return text;
}

/**
 * `codex exec` 단발 실행. 스키마가 있으면 `--output-schema` 로 강제하고 `-o` 파일을 읽습니다.
 * 프롬프트 본문은 stdin 으로 넣고 argv 에는 고정 지시만 둡니다(codex 는 stdin 을 프롬프트 뒤에 붙입니다).
 */
export class CodexCliClient implements TextClient {
  readonly name = "codex-cli";
  readonly billable = false;

  constructor(
    private readonly config: Config,
    private readonly deps: CliClientDeps = {},
  ) {}

  async complete(request: TextRequest): Promise<string> {
    const binary = requireBinary(this.config, "formatter", this.deps);
    const workdir = mkdtempSync(path.join(tmpdir(), "call-shorts-codex-"));
    const resultFile = path.join(workdir, "result.txt");
    try {
      const args = [
        "--no-daemon",
        "exec",
        CLI_STDIN_INSTRUCTION,
        "--ignore-user-config",
        "--ignore-rules",
        "--ephemeral",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--json",
        "-o",
        resultFile,
      ];
      if (this.config.codexCliModel) args.push("--model", this.config.codexCliModel);
      if (request.schema) {
        const schemaFile = path.join(workdir, "schema.json");
        writeFileSync(schemaFile, JSON.stringify(request.schema), { mode: 0o600 });
        args.push("--output-schema", schemaFile);
      }
      const result = await (this.deps.runner ?? runCliProcess)({
        file: binary,
        args,
        stdin: cliPrompt(request),
        env: { ...cliEnvironment(this.deps.env ?? process.env), ...CODEX_ENV },
        cwd: workdir,
        timeoutMs: this.config.llmCliTimeoutSec * 1000,
      });
      if (result.code !== 0 || result.timedOut) throw cliFailure("codex", result, this.config.llmCliTimeoutSec);

      const written = existsSync(resultFile) ? readFileSync(resultFile, "utf8") : "";
      const text = written.trim() ? written : lastAgentMessage(result.stdout);
      if (!text.trim()) {
        throw new ProviderError("codex CLI 응답에서 결과를 찾지 못했습니다.", {
          hint: "`codex exec` 로그인·사용량을 확인하세요.",
        });
      }
      return stripFence(text);
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  }
}

/**
 * 이 단계에 쓸 텍스트 호출기를 정합니다. LLM_BACKEND=api 면 기존 REST 경로,
 * cli/auto 면 설치된 CLI 세션을 씁니다.
 */
export function createTextClient(config: Config, role: TextRole, deps: CliClientDeps = {}): TextClient {
  const route = textRoute(config, role, { env: deps.env });
  if (route.backend === "cli") {
    return role === "planner" ? new ClaudeCliClient(config, deps) : new CodexCliClient(config, deps);
  }
  return role === "planner"
    ? { name: "anthropic", billable: true, complete: (request) => callAnthropic(config, request) }
    : { name: "openai", billable: true, complete: (request) => callOpenAI(config, request) };
}

export interface ImageRequest {
  prompt: string;
  dest: string;
  references?: string[];
  aspectRatio?: string;
}

export interface ImageModel {
  name: string;
  priceUsd: number;
  generate(request: ImageRequest): Promise<string>;
}

function writeBase64Image(data: string, dest: string): string {
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, Buffer.from(data, "base64"));
  return dest;
}

export function createGeminiImage(config: Config): ImageModel {
  return {
    name: `gemini:${config.imageModel}`,
    priceUsd: config.imagePriceUsd,
    async generate(request) {
      if (!config.geminiApiKey) throw new ConfigError("GEMINI_API_KEY가 필요합니다 (.env).");
      const parts: Array<Record<string, unknown>> = [];
      for (const reference of request.references ?? []) {
        const mime = reference.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
        parts.push({ inline_data: { mime_type: mime, data: readFileSync(reference).toString("base64") } });
      }
      parts.push({ text: request.prompt });
      const payload = {
        contents: [{ role: "user", parts }],
        generationConfig: {
          responseModalities: ["IMAGE"],
          imageConfig: { aspectRatio: request.aspectRatio ?? "9:16", imageSize: "2K" },
        },
      };
      const url = `${GEMINI_URL.replace("{model}", config.imageModel)}?key=${config.geminiApiKey}`;
      const data = await postJson<{ candidates?: Array<{ content?: { parts?: Array<Record<string, unknown>> } }> }>(url, {
        payload,
        timeoutMs: 300_000,
        provider: "gemini-image",
      });
      for (const candidate of data.candidates ?? []) {
        for (const part of candidate.content?.parts ?? []) {
          const inline = (part.inline_data ?? part.inlineData) as { data?: string } | undefined;
          if (inline?.data) return writeBase64Image(inline.data, request.dest);
        }
      }
      throw new ProviderError("gemini 이미지 응답에 이미지가 없습니다 (safety 필터 가능).");
    },
  };
}

export function createOpenAIImage(config: Config): ImageModel {
  return {
    name: `openai-image:${config.imageModelFallback}`,
    priceUsd: 0.08,
    async generate(request) {
      if (!config.openaiApiKey) throw new ConfigError("OPENAI_API_KEY가 필요합니다 (.env).");
      const client = createOpenAIClient({ apiKey: config.openaiApiKey, timeoutMs: 300_000 });
      const data = await client.images.generate({
        model: config.imageModelFallback,
        prompt: request.prompt,
        size: "1024x1536",
        n: 1,
      }).catch((error) => wrapSdkError("openai-image", error));
      const first = data.data?.[0];
      if (!first) throw new ProviderError("openai 이미지 응답에 결과가 없습니다.");
      if (first.b64_json) return writeBase64Image(first.b64_json, request.dest);
      if (first.url) {
        const response = await fetch(first.url);
        mkdirSync(path.dirname(request.dest), { recursive: true });
        writeFileSync(request.dest, Buffer.from(await response.arrayBuffer()));
        return request.dest;
      }
      throw new ProviderError("openai 이미지 응답 형식을 해석할 수 없습니다.");
    },
  };
}

export const mockImage: ImageModel = {
  name: "mock-image",
  priceUsd: 0,
  async generate(request) {
    const index = Math.abs(hashString(request.dest)) % 97 + 1;
    return renderDoodleCut(request.dest, index, { width: 720, height: 1280 });
  },
};

function hashString(value: string): number {
  let hash = 0;
  for (const char of value) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return hash;
}

export function createImageModel(config: Config): ImageModel {
  if (config.dryRun || config.imageProvider === "mock") return mockImage;
  if (config.imageProvider === "gemini") {
    if (!config.geminiApiKey) {
      throw new ConfigError("이미지 생성에는 GEMINI_API_KEY 가 필요합니다 (.env).", {
        hint: "텍스트 단계와 다릅니다 — claude/codex CLI 로는 PNG 를 만들 수 없습니다. IMAGE_PROVIDER=mock 또는 dry-run 으로 시험하세요.",
      });
    }
    return createGeminiImage(config);
  }
  if (config.imageProvider === "openai") {
    if (!config.openaiApiKey) {
      throw new ConfigError("이미지 생성에는 OPENAI_API_KEY 가 필요합니다 (.env).", {
        hint: "텍스트 단계와 다릅니다 — claude/codex CLI 로는 PNG 를 만들 수 없습니다. IMAGE_PROVIDER=mock 또는 dry-run 으로 시험하세요.",
      });
    }
    return createOpenAIImage(config);
  }
  throw new ConfigError(`알 수 없는 이미지 제공자: ${config.imageProvider}`);
}
