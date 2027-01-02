import { createServer } from "node:http";
import { connectToWhatsApp, stopConnecting } from "./socket";
import { getSupabaseAdmin } from "../lib/supabase-admin";
import { isConnected } from "./send";
import { startOutboxPoller, stopOutboxPoller } from "./outbox";

const PORT = Number(process.env.PORT ?? 8080);
const SESSION = process.env.WA_SESSION_NAME?.trim() || "default";

async function main(): Promise<void> {
  const db = getSupabaseAdmin();

  // Read-only health endpoint: always-on hosts (Railway, Render, Fly) probe a
  // port to decide the process is alive. It cannot send messages.
  const server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, connected: isConnected() }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });
  server.listen(PORT, () => console.log(`[worker] listening on port ${PORT}`));

  const shutdown = () => {
    console.log("[worker] shutting down");
    stopOutboxPoller();
    stopConnecting();
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  await connectToWhatsApp(db, SESSION);
  startOutboxPoller(db);
}

main().catch((err: unknown) => {
  console.error("[worker] fatal:", err instanceof Error ? err.message : "unknown error");
  process.exit(1);
});
