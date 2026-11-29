/**
 * run.py's Preview: Python's html.parser.HTMLParser reduced to what Preview reads (start and end tags,
 * attributes, text, script/style raw text), and the Preview handler itself. Public post pages only.
 */
import { key, PyError } from "./outreach";
import { pyLen, pySlice, pySplit } from "./pystr";

// html.unescape: numeric references with Python's replacements, and the named references a blog page uses.
const named: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u{a0}", middot: "\u{b7}", hellip: "\u{2026}",
  ldquo: "\u{201c}", rdquo: "\u{201d}", lsquo: "\u{2018}", rsquo: "\u{2019}", ndash: "\u{2013}", mdash: "\u{2014}",
  bull: "\u{2022}", copy: "\u{a9}", reg: "\u{ae}", trade: "\u{2122}", times: "\u{d7}", divide: "\u{f7}", deg: "\u{b0}",
  plusmn: "\u{b1}", laquo: "\u{ab}", raquo: "\u{bb}", larr: "\u{2190}", rarr: "\u{2192}", uarr: "\u{2191}", darr: "\u{2193}",
  hearts: "\u{2665}", star: "\u{2606}", zwj: "\u{200d}", zwnj: "\u{200c}", lrm: "\u{200e}", rlm: "\u{200f}",
  ensp: "\u{2002}", emsp: "\u{2003}", thinsp: "\u{2009}", shy: "\u{ad}", cent: "\u{a2}", pound: "\u{a3}", yen: "\u{a5}",
  euro: "\u{20ac}", sect: "\u{a7}", para: "\u{b6}", frac12: "\u{bd}", frac14: "\u{bc}", frac34: "\u{be}",
  sup2: "\u{b2}", sup3: "\u{b3}", iexcl: "\u{a1}", iquest: "\u{bf}", tilde: "\u{2dc}", circ: "\u{2c6}",
};
// Named references Python also accepts without the semicolon (the HTML 4 set, as far as a page uses it).
const legacy = ["amp", "lt", "gt", "quot", "nbsp", "copy", "reg", "deg", "middot", "times", "divide", "laquo", "raquo", "cent", "pound", "yen", "sect", "para", "plusmn", "shy", "iexcl", "iquest", "frac12", "frac14", "frac34", "sup2", "sup3"];
const windows1252: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x2c6, 0x89: 0x2030,
  0x8a: 0x160, 0x8b: 0x2039, 0x8c: 0x152, 0x8e: 0x17d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022,
  0x96: 0x2013, 0x97: 0x2014, 0x98: 0x2dc, 0x99: 0x2122, 0x9a: 0x161, 0x9b: 0x203a, 0x9c: 0x153, 0x9e: 0x17e, 0x9f: 0x178,
};
function codePoint(number: number) {
  if (number === 0) return "\u{fffd}";
  if (number === 0x0d) return "\r";
  if (Object.hasOwn(windows1252, number)) return String.fromCodePoint(windows1252[number]);
  if ([0x81, 0x8d, 0x8f, 0x90, 0x9d].includes(number)) return String.fromCodePoint(number);
  if ((number >= 0xd800 && number <= 0xdfff) || number > 0x10ffff) return "\u{fffd}";
  if ((number >= 0x1 && number <= 0x8) || number === 0xb || (number >= 0xe && number <= 0x1f) || (number >= 0x7f && number <= 0x9f) ||
    (number >= 0xfdd0 && number <= 0xfdef) || (number & 0xfffe) === 0xfffe)
    return "";
  return String.fromCodePoint(number);
}
export function unescape(text: string) {
  if (!text.includes("&")) return text;
  return text.replace(/&(#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[^\t\n\f <&#;]{1,32};?)/g, (whole, body: string) => {
    if (body.startsWith("#")) {
      const digits = body.replace(/;$/, "");
      const number = /^#[xX]/.test(digits) ? parseInt(digits.slice(2), 16) : parseInt(digits.slice(1), 10);
      return codePoint(number);
    }
    if (body.endsWith(";") && Object.hasOwn(named, body.slice(0, -1))) return named[body.slice(0, -1)];
    for (let length = body.length - (body.endsWith(";") ? 1 : 0); length > 1; length--) {
      const prefix = body.slice(0, length);
      if (legacy.includes(prefix)) return named[prefix] + body.slice(length);
    }
    return whole;
  });
}

export type Attrs = [name: string, value: string | null][];
export interface Handler {
  start(tag: string, attrs: Attrs): void;
  end(tag: string): void;
  data(text: string): void;
}

const tagName = /([a-zA-Z][^\t\n\r\f />\x00]*)(?:\s|\/(?!>))*/y;
const attribute = /([^\s/>][^\s/=>]*)(\s*=+\s*('[^']*'|"[^"]*"|(?!['"])[^>\s]*))?(?:\s|\/(?!>))*/y;
const endTag = /<\/([a-zA-Z][^\t\n\r\f />\x00]*)[^>]*>/y;
const rawText = ["script", "style"];

/** HTMLParser.feed(page) with convert_charrefs: text is unescaped, script/style content is raw. */
export function parseHtml(page: string, handler: Handler) {
  let index = 0;
  let text = "";
  const flush = () => {
    if (text) handler.data(unescape(text));
    text = "";
  };
  while (index < page.length) {
    const open = page.indexOf("<", index);
    if (open < 0) {
      text += page.slice(index);
      break;
    }
    text += page.slice(index, open);
    index = open;
    if (page.startsWith("<!--", index)) {
      flush();
      const close = page.indexOf("-->", index + 4);
      index = close < 0 ? page.length : close + 3;
      continue;
    }
    if (page.startsWith("<![CDATA[", index)) {
      flush();
      const close = page.indexOf("]]>", index);
      index = close < 0 ? page.length : close + 3;
      continue;
    }
    if (page.startsWith("</", index)) {
      endTag.lastIndex = index;
      const match = endTag.exec(page);
      const close = page.indexOf(">", index);
      if (close < 0) break;
      flush();
      if (match) handler.end(match[1].toLowerCase());
      index = match ? endTag.lastIndex : close + 1;
      continue;
    }
    if (page[index + 1] === "!" || page[index + 1] === "?") {
      const close = page.indexOf(">", index);
      if (close < 0) break;
      flush();
      index = close + 1;
      continue;
    }
    tagName.lastIndex = index + 1;
    const name = tagName.exec(page);
    if (!name) {
      text += "<";
      index++;
      continue;
    }
    let position = tagName.lastIndex;
    const attrs: Attrs = [];
    let closed: "" | ">" | "/>" = "";
    while (position < page.length) {
      if (page[position] === ">") {
        closed = ">";
        position++;
        break;
      }
      if (page.startsWith("/>", position)) {
        closed = "/>";
        position += 2;
        break;
      }
      attribute.lastIndex = position;
      const match = attribute.exec(page);
      if (!match || attribute.lastIndex === position) break;
      let value: string | null = match[3] ?? null;
      if (value !== null && value.length >= 2 && (value[0] === "'" || value[0] === '"') && value.at(-1) === value[0]) value = value.slice(1, -1);
      if (value) value = unescape(value);
      attrs.push([match[1].toLowerCase(), value]);
      position = attribute.lastIndex;
    }
    if (!closed) {
      if (position >= page.length) break; // an unfinished tag waits for more input, which never comes
      text += "<";
      index++;
      continue;
    }
    flush();
    const tag = name[1].toLowerCase();
    handler.start(tag, attrs);
    index = position;
    if (closed === "/>") {
      handler.end(tag);
      continue;
    }
    if (rawText.includes(tag)) {
      const close = page.slice(index).search(new RegExp("</" + tag + "(?=[\\t\\n\\r\\f />])", "i"));
      if (close < 0) break; // raw text without its end tag is held back
      if (close > 0) handler.data(page.slice(index, index + close));
      index += close;
    }
  }
  flush();
}

/** int() of a JSON value: whole numbers, digit strings, booleans; anything else is TypeError or ValueError. */
function pyInt(value: unknown): number {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return Math.trunc(value);
  if (typeof value === "string") {
    if (!/^\s*[+-]?[0-9]+(?:_[0-9]+)*\s*$/.test(value)) throw new PyError("ValueError", "invalid literal for int()");
    return Number(value.trim().replaceAll("_", ""));
  }
  throw new PyError("TypeError", "int() argument must be a string or a number");
}

const disclosure = /협찬|체험단|제공받|제공받아|원고료|광고/;
const visit = /주문|먹어|먹었|맛있|식감|방문|다녀|시켰|메뉴|촬영/;

/** run.py's Preview: og:title/og:description, se-text-paragraph lines, and v2_video modules. */
export class Preview implements Handler {
  meta: Record<string, string> = {};
  videos = 0;
  vertical = 0;
  paragraph: string[] | null = null;
  paragraphs: string[] = [];

  feed(page: string) {
    parseHtml(page, this);
  }

  start(tag: string, attrs: Attrs) {
    const a = Object.fromEntries(attrs) as Record<string, string | null>;
    if (tag === "p") this.paragraph = pySplit(a.class || "").includes("se-text-paragraph") ? [] : null;
    const property = a.property;
    if (tag === "meta" && (property === "og:title" || property === "og:description")) this.meta[property] = pySplit(a.content || "").join(" ");
    if (tag !== "script" || !a["data-module"]) return;
    try {
      const module = JSON.parse(a["data-module"]);
      if (module === null || typeof module !== "object" || Array.isArray(module) || module.type !== "v2_video") return;
      const data = key(module, "data");
      const width = pyInt(key(data, "originalWidth"));
      const height = pyInt(key(data, "originalHeight"));
      if (width > 0 && height > 0) {
        this.videos += 1;
        this.vertical += height > width ? 1 : 0;
      }
    } catch {
      // KeyError, TypeError, ValueError: not a usable video module.
    }
  }

  data(text: string) {
    if (this.paragraph !== null) this.paragraph.push(text);
  }

  end(tag: string) {
    if (tag === "p" && this.paragraph !== null) {
      const line = pySplit(this.paragraph.join("")).join(" ");
      if (pyLen(line) >= 8) this.paragraphs.push(line);
      this.paragraph = null;
    }
  }

  /** Keeps both a disclosure line and a first-hand line inside a short input. */
  excerpt() {
    const picks: string[] = [];
    for (const pattern of [disclosure, visit]) {
      const line = this.paragraphs.find((each) => pattern.test(each) && !picks.includes(each)) ?? "";
      if (line) picks.push(line);
    }
    if (!picks.length && this.paragraphs.length) picks.push(this.paragraphs[0]);
    return picks.map((each) => pySlice(each, 74)).join(" / ");
  }
}
