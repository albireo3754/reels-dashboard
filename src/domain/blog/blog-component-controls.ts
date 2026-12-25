import { escapeHtml as escape } from "./canonical-blog";
import { videoFlag } from "./blog-video";

export interface ComponentEdit {
  bundleId: string;
  tag: "Tags" | "Video" | "Heading";
  index: number;
  field: string;
  value: string;
}

export function tagControls(text: string) {
  return `<textarea class="ce-tags" data-field="text" rows="1" aria-label="해시태그" spellcheck="false" placeholder="#해시태그 추가" maxlength="20000">${escape(text)}</textarea>`;
}

export function headingControls(text: string) {
  return `<input type="text" class="ce-heading" data-field="text" aria-label="소제목" spellcheck="false" maxlength="200" value="${escape(text)}">`;
}

export function videoControls(attrs: Record<string,string | true>) {
  const value = (key: string) => String(attrs[key] ?? "");
  function select(key: string, label: string, choices: Record<string,string>) {
    const current = value(key) || (key === "fit" ? "contain" : "");
    if (current && !Object.hasOwn(choices, current)) choices[current] = current;
    const options = Object.entries(choices).map(([v, title]) =>
      `<option value="${escape(v)}"${v === current ? " selected" : ""}>${escape(title)}</option>`);
    return `<label>${label}<select data-field="${key}">${options.join("")}</select></label>`;
  }
  const input = (key: string, label: string) =>
    `<label>${label}<input type="text" data-field="${key}" maxlength="20000" value="${escape(value(key))}"></label>`;
  const flag = (key: string, label: string) =>
    `<label><input type="checkbox" data-field="${key}"${videoFlag(attrs[key]) ? " checked" : ""}>${label}</label>`;
  return `<details class="ce-video">
    <summary>영상 편집</summary>
    <div class="ce-video-fields">
      ${select("file","영상 파일",{})}
      <small role="status"></small>
      ${input("caption","영상 캡션")}
      ${input("alt","대체 텍스트")}
      <div>${select("ratio","화면 비율",{"":"원본","9:16":"9:16","4:5":"4:5","3:4":"3:4","1:1":"1:1","4:3":"4:3","16:9":"16:9"})}
      ${select("fit","맞춤",{contain:"전체 보기",cover:"채우기"})}</div>
      ${select("position","화면 위치",{"":"가운데","50% 0%":"위","50% 100%":"아래","0% 50%":"왼쪽","100% 50%":"오른쪽"})}
      <div>${flag("muted","음소거")}${flag("loop","반복 재생")}</div>
    </div>
  </details>`;
}
