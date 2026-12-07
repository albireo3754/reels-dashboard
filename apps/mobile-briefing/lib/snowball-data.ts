/// <reference types="vite/client" />

export type AgreedBottleneck = {
  name: string;
  summary: string;
};

export type Signal = {
  label: string;
  status: string;
  reason: string;
};

export type Priorities = {
  next: string;
  nextSubtitle: string;
  moonshot: string;
  moonshotSubtitle: string;
};

export type Channel = {
  name: string;
  role: string;
  metrics: string;
  monetizationStatus: string;
  bottleneck: string;
};

export type FlywheelLink = {
  from: string;
  to: string;
  status: string;
  note: string;
};

export type ScoredCandidate = {
  id: string;
  rank: number;
  title: string;
  score: number;
  breakdown: string;
  gate: string;
  verdict: string;
  revenuePath: string;
  effort: string;
};

export type Roadmap = {
  week1: string[];
  day30: string[];
  day90: string[];
};

export type DecisionRule = {
  verdict: string;
  condition: string;
  action: string;
};

export type ConditionalSecond = {
  title: string;
  condition: string;
  killRule: string;
};

export type NextOneThing = {
  title: string;
  subtitle: string;
  whyNow: string[];
  mechanism: string;
  notToDo: string[];
  roadmap: Roadmap;
  killOrGoCriteria: DecisionRule[];
  conditionalSecond: ConditionalSecond;
};

export type StopItem = {
  item: string;
  why: string;
  resumeCondition: string;
  reviewDate: string;
};

export type OneThing = {
  executiveSummary: string;
  channels: Channel[];
  flywheelLinks: FlywheelLink[];
  scoredCandidates: ScoredCandidate[];
  nextOneThing: NextOneThing;
  notToDoCorrected: StopItem[];
  unknownMetrics: string[];
};

export type FlippedAssumption = {
  currentPremise: string;
  ceiling: string;
  invertedPremise: string;
  newGame: string;
};

export type Experiment = {
  schedule: string;
  budget: string;
  action: string;
  passCriteria: string;
  failCriteria: string;
};

export type Hypothesis = {
  id: string;
  rank: number;
  title: string;
  tagline: string;
  scorecard: string;
  flippedPremise: string;
  mechanism10x: string;
  unfairAdvantage: string;
  revenueCeiling: string;
  experiment: Experiment;
  verdict: string;
};

export type TopMoonshot = {
  id: string;
  title: string;
  whyThisOne: string;
  corrections: string[];
  week1ExperimentSteps: string[];
};

export type MainlineBridge = {
  title: string;
  insight: string;
  immediateAction: string;
};

export type Moonshot = {
  moonshotThesis: string;
  flippedAssumptions: FlippedAssumption[];
  hypotheses: Hypothesis[];
  topMoonshot: TopMoonshot;
  mainlineBridges: MainlineBridge[];
};

export type MethodModule = {
  id: string;
  stepNumber: number;
  title: string;
  summary: string;
  keyQuestions: string[];
  frameworkSteps: string[];
  checklist: string[];
  antiPatterns: string[];
};

export type ScoreCriterion = {
  name: string;
  weight: number;
  description: string;
  scale1To5: string[];
};

export type Scorecard = {
  formula: string;
  criteria: ScoreCriterion[];
};

export type MoonshotComparison = {
  dimension: string;
  fantasy: string;
  realMoonshot: string;
};

export type MoonshotProtocol = {
  budgetRule: string;
  fantasyVsMoonshot: MoonshotComparison[];
  fiveSteps: string[];
};

export type Cadence = {
  weekly: string[];
  monthly: string[];
  quarterly: string[];
};

export type ReusablePrompt = {
  role: string;
  whenToUse: string;
  template: string;
};

export type CrossCheck = {
  topic: string;
  resolution: string;
};

export type Methodology = {
  title: string;
  corePhilosophy: string;
  modules: MethodModule[];
  scorecard: Scorecard;
  moonshotProtocol: MoonshotProtocol;
  cadence: Cadence;
  reusablePrompts: ReusablePrompt[];
  crossCheckDiscrepancies: CrossCheck[];
};

export type ChecklistAction = {
  id: string;
  track: string;
  owner: string;
  title: string;
};

export type AdpostExperiment = {
  id: string;
  order: number;
  title: string;
  category: string;
  evidenceGrade: string;
  hypothesis: string;
  singleVariable: string;
  control: string;
  targetAndV3Hook: string;
  primaryMetric: string;
  secondaryMetric: string;
  duration: string;
  passRule: string;
  failRollbackRule: string;
  userMinutes: string;
  riskGuardrail: string;
};

export type AdpostPlaybook = {
  meta: { version: string; author: string; sources: string[]; privacyNote: string };
  summary: { headline: string; expectation: string; measurementReality: string; biggestRisk: string };
  officialRulesTop5: string[];
  hardBansTop5: string[];
  setupChecklist: { id: string; item: string; owner: string; timing: string; status: string; note: string }[];
  immediateSafeTips: { title: string; detail: string; grade: string }[];
  experiments: AdpostExperiment[];
  mythsRejected: { myth: string; whyRejected: string }[];
  officialExtensions: { name: string; fitForRosy: string; terms: string; nextStep: string }[];
  checklistPatch: { action: string; label: string; owner: string; detail: string }[];
};

export type SnowballData = {
  edition: string;
  generatedAt: string;
  title: string;
  agreedBottleneck: AgreedBottleneck;
  signals: Signal[];
  priorities: Priorities;
  oneThing: OneThing;
  moonshot: Moonshot;
  methodology: Methodology;
  actions: ChecklistAction[];
  adpostPlaybook?: AdpostPlaybook;
};

// The private Sites repository owns this edition. Public checkouts have no strategy data.
const editions = import.meta.glob('./private/snowball.json');

export async function loadSnowballEdition(): Promise<SnowballData | undefined> {
  const load = editions['./private/snowball.json'];
  if (!load) return undefined;
  const edition = await load() as { default: SnowballData };
  return edition.default;
}
