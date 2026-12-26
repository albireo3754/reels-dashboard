export const commandMethods = [
  "status",
  "icloud.status",
  "authorize",
  "sync",
  "photos.search",
  "photos.search.page",
  "groups.list",
  "groups.show",
  "groups.inspect",
  "decisions.validate",
  "export.plan",
  "export.apply",
  "move.plan",
  "move.apply",
] as const;
export type CommandMethod = (typeof commandMethods)[number];
export type Arguments = Record<string, string>;
export interface Status {
  appVersion: string;
  protocolVersion: number;
  permission: string;
}
export interface Group {
  id: string;
  level: "coarse" | "fine";
  localDate: string;
  start?: string;
  end?: string;
  assetIDs: string[];
  warnings: string[];
}
export interface Groups {
  indexRunID: string;
  groups: Group[];
  level: "coarse" | "fine";
}
export interface Asset {
  id: string;
  capturedAt?: string;
  mediaKind: "photo" | "video";
  durationSeconds: number;
  pixelWidth: number;
  pixelHeight: number;
  hasLocation: boolean;
  publicFilename?: string;
}
export interface GroupDetail {
  indexRunID: string;
  group: Group;
  assets: Asset[];
}
export interface Decision {
  schemaVersion: 1;
  indexRunID: string;
  groupID: string;
  label: string;
  confidence: number;
  includedAssetIDs: string[];
  excludedAssetIDs: string[];
  evidenceReferences: string[];
  unknowns: string[];
}
export interface Sample {
  id: string;
  assetID: string;
  kind: string;
  relativePath: string;
  ocr: { text: string; confidence: number }[];
  privacyFlags: string[];
}
export interface Inspection {
  indexRunID: string;
  groupID: string;
  outputDirectory: string;
  sampleFiles: string[];
  evidenceJSON: string;
  summaryMarkdown: string;
  packet: { samples: Sample[]; assets: Asset[]; warnings: string[] };
  page: {
    pageNumber: number;
    pageSize: number;
    totalAssets: number;
    totalPages: number;
    assetIDs: string[];
    remainingAssetIDs: string[];
  };
}
export interface PlanEnvelope {
  plan: Record<string, unknown>;
  digest: string;
}
