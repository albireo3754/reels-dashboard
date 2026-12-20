import "./reader.css";
import { requireChatGPTUser } from "../chatgpt-auth";
import Reader from "../../components/blog-reader";
export const dynamic = "force-dynamic";
export default async function Page() {
  await requireChatGPTUser("/blog");
  return <Reader />;
}
