// Next.js calls register() once when the server starts. By default the background worker
// runs inside the web server process, so one process does everything.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && (process.env.EMBEDDED_WORKER ?? "true") === "true" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { startWorker } = await import("./worker/runner");
    startWorker();
  }
}
