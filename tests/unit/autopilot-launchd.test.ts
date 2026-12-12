import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

// The trigger decides when autopilot work may start: one LaunchAgent for work inside the hours,
// one that only refreshes around the clock. These checks read the templates as text, without launchd.
const dir = path.join(import.meta.dirname, "../../automation/launchd");
const read = (name: string) => readFile(path.join(dir, name), "utf8");
const strings = (xml: string, key: string) => {
  const block = xml.match(new RegExp(`<key>${key}</key>\\s*<array>([\\s\\S]*?)</array>`))?.[1] ?? "";
  return [...block.matchAll(/<string>([\s\S]*?)<\/string>/g)].map(m => m[1].replace(/&amp;/g, "&"));
};
const label = (xml: string) => xml.match(/<key>Label<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
const clock = (hhmm: string) => hhmm.slice(0, 2) + ":" + hhmm.slice(2);

test("launchd: the work trigger fires at :00 and :30 inside the active hours, and its shell guard skips a wake-up outside them", async () => {
  const xml = await read("com.rosy.reels-afterwork-autopilot.plist.template");
  assert.equal(label(xml), "com.rosy.reels-afterwork-autopilot");
  assert.doesNotMatch(xml, /<key>StartInterval<\/key>/, "work runs on the calendar, not on a period");
  const times = [...xml.matchAll(/<dict><key>Hour<\/key><integer>(\d+)<\/integer><key>Minute<\/key><integer>(\d+)<\/integer><\/dict>/g)]
    .map(m => `${m[1].padStart(2, "0")}:${m[2].padStart(2, "0")}`);
  // The work window lives only here and in the template: 09:00 inclusive to 18:30 exclusive, KST.
  const [from, to] = ["09:00", "18:30"];
  const expected: string[] = [];
  for (let minutes = 9 * 60; minutes < 18 * 60 + 30; minutes += 30)
    expected.push(`${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`);
  assert.deepEqual(times, expected);
  assert.ok(times.every(time => from <= time && time < to), "every calendar time lies inside the window");

  const args = strings(xml, "ProgramArguments");
  assert.deepEqual([args[0], args[1], args[3], args[4]], ["/bin/sh", "-c", "autopilot-work", "__REPO__/dist-cli/reels.mjs"]);
  const script = args[2];
  assert.match(script, /exec \/opt\/homebrew\/bin\/node "\$1" autopilot tick$/, "a plain work tick, never --refresh-only");
  const clockExpr = "$(TZ=Asia/Seoul /bin/date +%H%M)";
  assert.ok(script.includes(clockExpr), "the guard reads the KST clock");
  for (const [hhmm, runs] of [["0859", false], ["0900", true], ["1215", true], ["1829", true], ["1830", false], ["2310", false], ["0300", false]] as const) {
    const probe = script.replace(clockExpr, hhmm).replace(/exec \/opt\/homebrew\/bin\/node "\$1" autopilot tick$/, 'echo "RUN $1"');
    const out = execFileSync("/bin/sh", ["-c", probe, "autopilot-work", "/repo/dist-cli/reels.mjs"], { encoding: "utf8" }).trim();
    assert.equal(out === "RUN /repo/dist-cli/reels.mjs", runs, `${hhmm}: ${out}`);
    assert.equal(runs, from <= clock(hhmm) && clock(hhmm) < to, `${hhmm}: the guard window matches the calendar`);
  }
});

test("launchd: the refresh trigger runs tick --refresh-only every 30 minutes under its own label and logs", async () => {
  const xml = await read("com.rosy.reels-afterwork-autopilot-refresh.plist.template");
  assert.equal(label(xml), "com.rosy.reels-afterwork-autopilot-refresh");
  assert.deepEqual(strings(xml, "ProgramArguments"), ["/opt/homebrew/bin/node", "__REPO__/dist-cli/reels.mjs", "autopilot", "tick", "--refresh-only"]);
  assert.match(xml, /<key>StartInterval<\/key>\s*<integer>1800<\/integer>/);
  assert.match(xml, /<key>REELS_AUTOPILOT_AUTOMATED<\/key>\s*<string>1<\/string>/);
  assert.match(xml, /__USER_DATA__\/autopilot\/refresh\.log/);
  assert.doesNotMatch(xml, /autopilot\/tick(\.err)?\.log/, "it does not share the work trigger's logs");
});
