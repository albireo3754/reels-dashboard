import { z } from "zod";
import {
  blogCommentCreate,
  blogCommentDelete,
  blogCommentList,
  blogCommentUpdate,
} from "../../../domain/blog/blog-comments";
import { blogPublishCliInput } from "../../../domain/blog/blog-publication";
import { blogExtractInput } from "../../../domain/blog/blog-restore";
import { gifConvertInput } from "../../../domain/editing/gif-convert";
import { requirePort } from "../api/ports";
import { absolutePath } from "../model/inputs";
import { defineTool, toolGroup, type ToolFailure } from "../model/tool";

const commentWrite: ToolFailure = {
  list: "list-blog-comments",
  revision: { command: "list-blog-comments", field: "comments[].updatedAt" },
};

export const blogGroup = toolGroup({ summary: "Naver blog references, comment records and GIF motion clips.", guide: "blog" }, {
  reels_convert_gif: defineTool({
    summary: "Turn a video file into a silent, looping GIF.",
    description:
      "Convert a video file into a silent, endlessly looping GIF for blog motion clips. Default: whole length, width 480, 15 fps, bayer dither; start/end select a range (max 60 s). crop {x,y,width,height} keeps part of the displayed (rotated) frame as 0-1 fractions, e.g. drop the top 15% = {x:0, y:0.15, width:1, height:0.85}; width/fps/maxBytes apply to the cropped area and cropping stays on the VideoToolbox route. Removes audio and all metadata (including location), applies display rotation and tone-maps HDR/HLG to SDR. VideoToolbox (GPU) decode/rotate/tone-map/scale with CPU fallback; palette and GIF encoding on CPU. Returns outputPath, bytes, width, height, fps, frames, duration, elapsedMs, accel, crop (with source pixels) and warnings. Over 20 MB warns (Naver limit unverified); maxBytes lowers fps then width automatically. Source is never changed; existing outputs need overwrite. Not registered to any project.",
    input: gifConvertInput,
    readOnly: false,
    cli: { sample: { outputPath: "/abs/clip.gif", crop: `'{"x":0,"y":0.15,"width":1,"height":0.85}'` } },
    failure: {
      hint: "No command lists GIF conversions. The file appears at outputPath only when it is finished, so look for it there.",
    },
    run: (ports, input) => {
      ports.session.assertWritable();
      return requirePort(ports, "gif").convert(input);
    },
  }),
  reels_publish_blog: defineTool({
    summary: "Start a task that posts a blog manuscript.",
    description:
      "Start a Herdr task to publish one project's saved manuscript on Naver through Aside. Use only with explicit authorization for the selected project and mode. Set mode now for immediate publication or scheduled with scheduledAt in Korean time (+09:00). An overdue existing booking only triggers verification. The response identifies the Herdr task. Read the task's verified result before claiming publication or booking, and do not retry an uncertain launch.",
    input: blogPublishCliInput,
    readOnly: false,
    cliOnly: true,
    effects: { openWorld: true },
    cli: {
      ids: { projectId: "content-card" },
      sample: { mode: "scheduled", scheduledAt: "2026-01-15T20:30:00+09:00" },
    },
    failure: {
      state: { command: "get-content", by: "projectId" },
      hint: "The card changes only after the publishing task has checked Naver, so also look for its tab in Herdr.",
    },
    run: (ports, input) => {
      const blog = requirePort(ports, "blog");
      if (!blog.publish) throw new Error("UNSUPPORTED");
      return blog.publish(input);
    },
  }),
  reels_extract_blog_reference: defineTool({
    summary: "Save a Naver post's structure as a reference.",
    description:
      "Extract a Naver blog post (SmartEditor ONE) into a local reference folder: DOM block order, nested computed styles, partial text formatting, original text, photo groups/geometry and real anchors. Photos are stored as original CDN URLs only (no files). Validates block/character/image/anchor consistency, cross-checks component counts with the mobile page, writes reference-structures/templates/restore-report and a restore viewer, registers the folder in the Blog tab results, then re-renders it and compares each block height with the original. One extraction at a time; takes ~10-60s. Does not publish, comment or log in.",
    input: blogExtractInput,
    readOnly: false,
    effects: { openWorld: true },
    failure: { list: "list-blog-references" },
    run: (ports, input) => requirePort(ports, "blog").extract(input),
  }),
  reels_list_blog_references: defineTool({
    summary: "Registered blog reference folders.",
    description:
      "List registered blog reference result folders (authors, block counts, preview availability, read errors such as a moved folder).",
    input: z.strictObject({}),
    readOnly: true,
    run: (ports) => requirePort(ports, "blog").results(),
  }),
  reels_link_blog_reference: defineTool({
    summary: "Register an existing reference folder.",
    description:
      "Register an existing result folder containing reference-structures.json/.md (e.g. after the folder was moved). Idempotent. The Blog tab list refreshes automatically.",
    input: z.strictObject({ directory: absolutePath.describe("The folder that holds reference-structures.json.") }),
    readOnly: false,
    failure: { list: "list-blog-references" },
    run: (ports, input) => requirePort(ports, "blog").link(input.directory),
  }),
  reels_unlink_blog_reference: defineTool({
    summary: "Take a reference folder off the list.",
    description:
      "Remove a registered result folder from the Blog tab list by id (from reels_list_blog_references). Files are not deleted.",
    input: z.strictObject({ id: z.string().regex(/^[a-f0-9]{64}$/).describe("id of a folder from list_blog_references.") }),
    readOnly: false,
    failure: { list: "list-blog-references" },
    run: (ports, input) => requirePort(ports, "blog").unlink(input.id),
  }),
  reels_list_blog_comments: defineTool({
    summary: "Comments recorded for other blogs.",
    description:
      "List comments recorded for other Naver blog posts (newest first): post, the blogger's reciprocity promise, status draft/posted/reciprocated/no_reply/neighbor, the comment text and offered drafts. Filter by blogId, postUrl, status or text query. Use it to check earlier comments before drafting a new one.",
    input: blogCommentList,
    readOnly: true,
    run: (ports, input) => requirePort(ports, "blogComments").list(input),
  }),
  reels_create_blog_comment: defineTool({
    summary: "Record a comment for one blog post.",
    description:
      "Record a comment for one Naver blog post (status defaults to draft). The URL is normalized to https://m.blog.naver.com/<blogId>/<logNo>; a post that already has a record is rejected with DUPLICATE. Only stores the record; it never posts, likes or follows on Naver.",
    input: blogCommentCreate,
    readOnly: false,
    failure: { list: "list-blog-comments" },
    run: (ports, input) => requirePort(ports, "blogComments").create(input),
  }),
  reels_update_blog_comment: defineTool({
    summary: "Change a recorded comment.",
    description:
      "Change a recorded comment (status, posted text, drafts, note, postedAt) with updatedAt revision protection. Stores only; never posts to Naver.",
    input: blogCommentUpdate,
    readOnly: false,
    failure: commentWrite,
    run: (ports, input) => requirePort(ports, "blogComments").update(input),
  }),
  reels_remove_blog_comment: defineTool({
    summary: "Delete a recorded comment.",
    description:
      "Delete one recorded comment by id with updatedAt revision protection. Does not touch the comment on Naver.",
    input: blogCommentDelete,
    readOnly: false,
    effects: { destructive: true },
    failure: commentWrite,
    run: (ports, input) => requirePort(ports, "blogComments").remove(input),
  }),
});
