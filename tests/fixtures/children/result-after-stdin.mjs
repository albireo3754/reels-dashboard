process.stdin.resume();
process.stdin.on("end", () =>
  console.log(JSON.stringify({ type: "result", image: "private-base64-payload" })),
);
