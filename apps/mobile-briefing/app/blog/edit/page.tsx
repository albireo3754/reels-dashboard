import type { Metadata } from "next";
import "./edit.css";
import { requireChatGPTUser } from "../../chatgpt-auth";
import BlogEdit from "../../../components/blog-edit";
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "원고 수정 · 로지 제작 브리핑" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ content?: string | string[] }>;
}) {
  const { content } = await searchParams;
  const contentId = typeof content === "string" ? content : "";
  // Signing in returns to the same manuscript.
  await requireChatGPTUser(
    "/blog/edit" +
      (contentId ? "?content=" + encodeURIComponent(contentId) : ""),
  );
  return <BlogEdit contentId={contentId} />;
}
