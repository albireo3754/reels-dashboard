/** Python str behaviour the workflow port needs: whitespace, code-point lengths and slices, splitlines, repr. */

const ws = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u{1680}\\u{2000}-\\u{200a}\\u{2028}\\u{2029}\\u{202f}\\u{205f}\\u{3000}";
const runs = new RegExp("[" + ws + "]+", "u");
const leading = new RegExp("^[" + ws + "]+", "u");

/** str.split() with no separator: runs of Python whitespace, no empty pieces. */
export const pySplit = (value: string) => value.split(runs).filter((piece) => piece !== "");
/** str.lstrip(). */
export const pyLstrip = (value: string) => value.replace(leading, "");
/** len(str): code points, not UTF-16 units (an emoji is one). */
export const pyLen = (value: string) => Array.from(value).length;
/** str[:n] by code points. */
export function pySlice(value: string, end: number) {
  const points = Array.from(value);
  return points.length <= end ? value : points.slice(0, end).join("");
}
const boundary = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u{2028}\u{2029}]/u;
/** str.splitlines(): the line boundaries Python knows, no trailing empty line. */
export function pySplitlines(value: string) {
  if (value === "") return [];
  const lines = value.split(boundary);
  if (new RegExp("(?:" + boundary.source + ")$", "u").test(value)) lines.pop();
  return lines;
}
/** repr(str). */
export const pyRepr = (value: string) =>
  value.includes("'") && !value.includes('"') ? JSON.stringify(value) : "'" + value.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
/** repr(list of str), as sys.argv[1:3] or a command line prints. */
export const pyReprList = (values: readonly string[]) => "[" + values.map(pyRepr).join(", ") + "]";
