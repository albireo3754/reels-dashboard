const reply = require("./settings.cjs");

let text = "";
process.stdin.on("data", (chunk) => (text += chunk));
process.stdin.on("end", () => {
  if (reply.raw) return process.stdout.write(reply.raw);
  const result = reply.reportsParentPid ? { parentPid: process.ppid } : reply.result;
  const bytes = Buffer.from(
    JSON.stringify({ protocol: 1, id: reply.id ?? JSON.parse(text).id, ok: !reply.error, result, error: reply.error }),
  );
  if (!reply.pausesInside) return process.stdout.write(bytes);
  const insideCharacter = bytes.indexOf(Buffer.from(reply.pausesInside)) + 1;
  process.stdout.write(bytes.subarray(0, insideCharacter));
  setTimeout(() => process.stdout.end(bytes.subarray(insideCharacter)), 10);
});
