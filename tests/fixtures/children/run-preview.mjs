const [moduleUrl, options, job] = process.argv.slice(2);
const { createPreviewRunner } = await import(moduleUrl);
await createPreviewRunner(JSON.parse(options))(JSON.parse(job));
