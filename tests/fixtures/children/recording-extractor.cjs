const fs = require("node:fs");
const { marker } = require("./settings.cjs");

fs.appendFileSync(marker, "x");
fs.writeFileSync(process.argv.at(-1), "jpeg");
