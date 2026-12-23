import { requireChatGPTUser } from "../chatgpt-auth";
import { Recall } from "../../components/recall";
export default async function Page() {
  await requireChatGPTUser("/recall");
  return <Recall />;
}
