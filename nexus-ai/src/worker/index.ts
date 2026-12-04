// Standalone background worker: `npm run worker`. Use this when EMBEDDED_WORKER=false
// (for example when the web app runs on a serverless host).
import fs from "node:fs";
if (fs.existsSync(".env")) process.loadEnvFile(".env");
const { startWorker } = await import("./runner");
startWorker();
