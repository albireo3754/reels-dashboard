import { writeFile } from "node:fs/promises";
import path from "node:path";

const here = import.meta.dirname;

type Child =
  | "idle"
  | "progress-then-hold"
  | "fail-with-diagnostic"
  | "echo-stdin"
  | "result-after-stdin"
  | "run-preview";

export const nodeArgsForChild = (name: Child, ...args: string[]) => [
  path.join(here, name + ".mjs"),
  ...args,
];

type Executable =
  | "fake-aside"
  | "edits-native-helper"
  | "recording-extractor"
  | "controlled-encoder"
  | "preview-ffprobe"
  | "preview-ffmpeg";

export const settingsFileOf = (executable: string) => executable + ".settings.json";

export async function installExecutable(name: Executable, target: string, settings?: object) {
  const program = JSON.stringify(path.join(here, name + ".cjs"));
  await writeFile(target, "#!" + process.execPath + "\nrequire(" + program + ");\n", { mode: 0o755 });
  if (settings) await writeFile(settingsFileOf(target), JSON.stringify(settings));
  return target;
}
