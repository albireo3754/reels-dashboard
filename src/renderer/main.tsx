import "../shared/ui/tokens.css";
import "../shared/ui/components.css";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ShortcutsProvider } from "../shared/ui/shortcuts";
import {CanonicalBlogEditor} from "../features/canonical-blog";
import { InputFormPage } from "../features/input-forms";
import { createDemoBridge } from "../middleware/ipc/demo/demo";
import { createWebBridge } from "../middleware/ipc/web";
import "./styles.css";
const bridge =
  window.reels ??
  (new URLSearchParams(location.search).get("demo") === "1"
    ? createDemoBridge()
    : createWebBridge());
const params = new URLSearchParams(location.search);
// `?form`: the input form window and the workflow server's web page, without the app shell.
createRoot(document.getElementById("root")!).render(
  params.has("blogEditor") ? <CanonicalBlogEditor/>
    : params.has("form") ? <InputFormPage/>
      : <ShortcutsProvider host={bridge.workbench}><App bridge={bridge} /></ShortcutsProvider>,
);
