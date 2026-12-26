import { z } from "zod";
import { instagramTopicsInput } from "../../../domain/insights/instagram-insights";
import { youtubeGetInput, youtubeWatchInput } from "../../../domain/insights/youtube-metrics";
import { pageFields, pageOf, wantsPage } from "../../../shared/lib/page";
import { requirePort } from "../api/ports";
import { defineTool, toolGroup } from "../model/tool";

export const insightsGroup = toolGroup({ summary: "Private Instagram insights, topic labels and YouTube video metrics.", guide: "insights" }, {
  reels_get_youtube_metrics: defineTool({
    summary: "Stored YouTube video metrics.",
    description:
      "Read the stored YouTube record: connected channel, watched episodes, and per video title, privacy, publish time, duration, views, likes and comments as of collectedAt. No network request; pass a snapshotId from history for an older record. Null means not provided or not public, never zero. Retention and other Analytics values are not collected.",
    input: youtubeGetInput,
    readOnly: true,
    run: (ports, input) => requirePort(ports, "youtubeMetrics").get(input),
  }),
  reels_refresh_youtube_metrics: defineTool({
    summary: "Read new YouTube metrics and store them.",
    description:
      "Read the connected channel's newest 50 uploads and watched videos from the YouTube Data API (GET only) and store them. Needs the desktop's configured credential file. Does not change anything on YouTube; a failure keeps the previous record.",
    input: z.strictObject({}),
    readOnly: false,
    effects: { openWorld: true },
    failure: { state: { command: "get-youtube-metrics" } },
    run: (ports) => {
      ports.session.assertWritable();
      return requirePort(ports, "youtubeMetrics").refresh();
    },
  }),
  reels_set_youtube_watch: defineTool({
    summary: "Replace the list of watched episodes.",
    description:
      "Replace the list of episodes kept on screen, e.g. [{label:\"EP05\",videoId:null}] before upload. videoId is the 11-character YouTube ID.",
    input: z.strictObject({
      videos: youtubeWatchInput.describe("The whole new list; videoId is null until the upload exists."),
    }),
    readOnly: false,
    cli: { sample: { videos: `'[{"label":"EP05","videoId":null}]'` } },
    failure: { state: { command: "get-youtube-metrics" } },
    run: (ports, input) => {
      ports.session.assertWritable();
      return requirePort(ports, "youtubeMetrics").setWatch(input.videos);
    },
  }),
  reels_get_instagram_insights: defineTool({
    summary: "Stored Instagram insights and topic labels.",
    description:
      "Read private Instagram connection status, latest or selected snapshot, history and topic labels. Never returns tokens or credential paths; does not call Instagram. limit and offset return a part of snapshot.media, newest first, and add total and nextOffset. No insights enter shared snapshots.",
    input: z.strictObject({ snapshotId: z.string().uuid().optional().describe("An older snapshot, by its id in history. Default: the latest."), ...pageFields }),
    readOnly: true,
    cli: { smaller: [{ limit: 10 }] },
    run: async (ports, { limit, offset, ...selected }) => {
      const state = await requirePort(ports, "instagramInsights").get(selected);
      const page = { limit, offset };
      if (!wantsPage(page)) return state;
      const { items, ...rest } = pageOf(state.snapshot?.media ?? [], page);
      return { ...rest, ...state, snapshot: state.snapshot && { ...state.snapshot, media: items } };
    },
  }),
  reels_refresh_instagram_insights: defineTool({
    summary: "Start reading new Instagram insights.",
    description:
      "Start reading the connected owner's Instagram profile and latest 100 media insights using the desktop's configured token file. Returns immediately; poll get_instagram_insights until busy=false and inspect lastError. Saves a private snapshot only on completion; authentication/rate limits preserve the last success. No OAuth, publishing or scheduling. Never retry an uncertain start.",
    input: z.strictObject({}),
    readOnly: false,
    effects: { openWorld: true },
    failure: { state: { command: "get-instagram-insights" } },
    run: (ports) => {
      ports.session.assertWritable();
      return requirePort(ports, "instagramInsights").refresh();
    },
  }),
  reels_set_instagram_topics: defineTool({
    summary: "Label Instagram posts with topics.",
    description:
      "Update topic labels for media in the current owner's latest Instagram snapshot. Partial merge, empty string clears a label. Does not modify posts, production projects or raw metric history.",
    input: z.strictObject({
      topics: instagramTopicsInput.describe("Label by media id of the latest snapshot. Posts left out keep theirs; an empty label clears it."),
    }),
    readOnly: false,
    cli: { sample: { topics: `'{"123":"Example topic"}'` } },
    failure: { state: { command: "get-instagram-insights" } },
    run: (ports, input) => {
      ports.session.assertWritable();
      return requirePort(ports, "instagramInsights").setTopics(input.topics);
    },
  }),
});
