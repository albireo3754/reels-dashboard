// instructions.json: fail-closed parsing of the local switch and agent profiles.
import os from "node:os";
import path from "node:path";
import { readFile } from "node:fs/promises";
import {
  FORBIDDEN_MODE,
  OPTION_VALUE,
  type AgentName,
} from "./shared";

type AgentProfile = { provider: string; model: string; mode: string };

export interface InstructionConfig {
  enabled: boolean;
  maxActive: number;
  launcher: string;
  agents: Record<AgentName, AgentProfile>;
  provider: string;
  model: string;
  mode: string;
  cwd: string;
  preMergeCwd: string;
  /** 0 keeps a long run going (the site shows it as delayed); >0 stops it and reports TIMEOUT. */
  stopAfterMinutes: number;
  pollSeconds: number;
  retentionDays: number;
}
export type LoadedConfig = InstructionConfig & { valid: boolean };

export function defaultConfig(home = os.homedir()): InstructionConfig {
  return {
    enabled: false,
    maxActive: 1,
    launcher: "paseo",
    agents: {
      makima: { provider: "claude", model: "claude-sonnet-5-5", mode: "auto" },
      reze: { provider: "codex", model: "gpt-6.2-sol", mode: "auto" },
    },
    provider: "claude",
    model: "claude-sonnet-5-5",
    mode: "auto",
    cwd: path.join(home, "Obsidian"),
    preMergeCwd: path.join(home, "side", "reels-dashboard"),
    stopAfterMinutes: 0,
    pollSeconds: 15,
    retentionDays: 7,
  };
}

const intIn = (v: unknown, lo: number, hi: number) =>
  Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

/** Parses instructions.json. Anything unexpected turns the feature off (fail closed). */
export function parseConfig(raw: unknown, home = os.homedir()): LoadedConfig {
  const base = defaultConfig(home);
  const off = { ...base, enabled: false, valid: false };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return off;
  const next: InstructionConfig = { ...base };
  for (const [key, value] of Object.entries(raw)) {
    switch (key) {
      case "enabled":
        if (typeof value !== "boolean") return off;
        next.enabled = value;
        break;
      case "maxActive":
        if (!intIn(value, 0, 2)) return off;
        next.maxActive = value as number;
        break;
      case "launcher":
        if (typeof value !== "string") return off;
        next.launcher = value;
        break;
      case "agents":
        if (!value || typeof value !== "object" || Array.isArray(value))
          return off;
        for (const [name, profile] of Object.entries(value)) {
          if (name !== "makima" && name !== "reze") return off;
          if (!profile || typeof profile !== "object" || Array.isArray(profile))
            return off;
          for (const [field, option] of Object.entries(profile)) {
            if (field !== "mode" && field !== "model") return off;
            if (typeof option !== "string" || !OPTION_VALUE.test(option))
              return off;
            if (field === "mode" && FORBIDDEN_MODE.test(option)) return off;
            next.agents[name][field] = option;
          }
        }
        break;
      case "provider":
      case "model":
      case "mode":
        if (typeof value !== "string" || !OPTION_VALUE.test(value)) return off;
        next[key] = value;
        break;
      case "cwd":
      case "preMergeCwd":
        if (
          typeof value !== "string" ||
          !path.isAbsolute(value) ||
          path.normalize(value) !== value
        )
          return off;
        next[key] = value;
        break;
      case "stopAfterMinutes":
        if (!intIn(value, 0, 24 * 60)) return off;
        next.stopAfterMinutes = value as number;
        break;
      case "pollSeconds":
        if (!intIn(value, 10, 30)) return off;
        next.pollSeconds = value as number;
        break;
      case "retentionDays":
        if (!intIn(value, 1, 90)) return off;
        next.retentionDays = value as number;
        break;
      default:
        return off;
    }
  }
  if (FORBIDDEN_MODE.test(next.mode)) return off;
  return { ...next, valid: true };
}

export async function loadConfig(
  root: string,
  home = os.homedir(),
): Promise<LoadedConfig> {
  let text: string;
  try {
    text = await readFile(path.join(root, "instructions.json"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      return { ...defaultConfig(home), valid: true };
    return { ...defaultConfig(home), valid: false };
  }
  try {
    return parseConfig(JSON.parse(text), home);
  } catch {
    return { ...defaultConfig(home), valid: false };
  }
}

export const switchOn = (c: LoadedConfig) =>
  c.valid && c.enabled && c.launcher === "paseo";
