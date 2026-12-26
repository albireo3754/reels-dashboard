import { selectionExecute, selectionQuery, selectionUpdate } from "../../../domain/analysis/analysis-selection";
import { analysisCorrection, analysisQuery, analysisStart } from "../../../domain/analysis/media-analysis";
import { requirePort } from "../api/ports";
import { defineTool, toolGroup, type ToolFailure } from "../model/tool";

const ids = { projectId: "content-card" } as const;
/** Selections and analyses are separate records of a card, each with its own revision. */
const revisedBy = (command: string): ToolFailure => ({
  state: { command, by: "projectId" },
  revision: { command, by: "projectId", field: "revision" },
});

export const analysisGroup = toolGroup({ summary: "Image and frame analysis of a project folder.", guide: "analysis" }, {
  reels_get_analysis_selection: defineTool({
    summary: "Usable, representative and used media.",
    description: "Read independent candidate, group/representative and actual-use records.",
    input: selectionQuery,
    readOnly: true,
    cli: { ids, positional: "projectId" },
    run: (ports, input) => requirePort(ports, "analysisSelection").search(input),
  }),
  reels_run_analysis_selection: defineTool({
    summary: "Pick usable, representative candidates.",
    description:
      "Collect conservative usability candidates from analysis, group perceptually similar sample images and select representatives with recorded reasons. Separate from paid analysis. Revision protected.",
    input: selectionExecute,
    readOnly: false,
    lock: "analysis",
    cli: { ids },
    failure: revisedBy("get-analysis-selection"),
    run: (ports, input) => requirePort(ports, "analysisSelection").execute(input),
  }),
  reels_update_analysis_selection: defineTool({
    summary: "Record a person's choice of candidates.",
    description:
      "Record human usability, representative choice or actual content/edit usage. Nothing is deleted or hidden.",
    input: selectionUpdate,
    readOnly: false,
    cli: { ids, sample: { candidate: `'{"sampleId":"sample","usable":true,"reason":"human review"}'` } },
    failure: revisedBy("get-analysis-selection"),
    run: (ports, input) => requirePort(ports, "analysisSelection").update(input),
  }),
  reels_start_analysis: defineTool({
    summary: "Analyze the images of a card's folder.",
    description:
      "Analyze a linked project folder with the selected image analyzer. Sends sampled images to the provider using existing CLI login. Async: query analysis for progress; never automatically retry uncertain starts. Photos and three video stills per source, no motion/audio claims. batchImages (default 5, max 10) frames go to the model per call. model/reasoning pick the Codex model per run. isolated: true makes a comparison run (e.g. a new model on the same cuts): always calls the model, records results and usage in runs/results with isolated: true, but they never replace effective results, search matches, selection or reuse, and a supplied context is used for that run only (no expectedRevision needed, saved context unchanged).",
    input: analysisStart,
    readOnly: false,
    lock: "analysis",
    cli: { ids },
    failure: revisedBy("search-analysis"),
    run: (ports, input) => requirePort(ports, "analysis").start(input),
  }),
  reels_search_analysis: defineTool({
    summary: "Search image descriptions, tags and OCR.",
    description:
      "Search project image/frame descriptions, tags, OCR and human corrections; includes run progress/errors and source timestamps.",
    input: analysisQuery,
    readOnly: true,
    cli: { ids, positional: "projectId" },
    run: (ports, input) => requirePort(ports, "analysis").search(input),
  }),
  reels_correct_analysis: defineTool({
    summary: "Save a person's correction of an analysis.",
    description: "Preserve a human correction separately from model results, with revision protection.",
    input: analysisCorrection,
    readOnly: false,
    cli: { ids },
    failure: revisedBy("search-analysis"),
    run: (ports, input) => requirePort(ports, "analysis").correct(input),
  }),
});
