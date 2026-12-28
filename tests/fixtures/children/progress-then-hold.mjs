import { existsSync } from "node:fs";

const releaseFile = process.argv[2];
console.log(JSON.stringify({ type: "progress", percent: 45 }));
const waiting = setInterval(() => {
  if (!existsSync(releaseFile)) return;
  clearInterval(waiting);
  console.error("완료 진단");
}, 20);
