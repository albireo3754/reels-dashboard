import { writeFileSync } from "node:fs";

process.on("SIGTERM", () => {});
writeFileSync(process.argv[2], String(process.pid));
setTimeout(() => {}, 20_000);
