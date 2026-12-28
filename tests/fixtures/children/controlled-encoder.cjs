const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { marker, release } = require("./settings.cjs");

const child = spawn("/bin/sleep", ["300"], { stdio: "ignore" });
fs.writeFileSync(process.argv.at(-1), "partial-output");
fs.appendFileSync(marker, JSON.stringify([process.pid, child.pid]) + "\n");
const waiting = setInterval(() => {
  if (!fs.existsSync(release)) return;
  clearInterval(waiting);
  child.kill();
}, 15);
