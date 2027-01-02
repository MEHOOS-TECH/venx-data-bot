import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
} from "baileys";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clearAuthState, useSupabaseAuthState } from "./auth-state";
import { attachInboundHandler } from "./messages";
import { setSocket } from "./send";

const MAX_RECONNECT_DELAY_MS = 30_000;

let stopped = false;
let connecting = false;
let generation = 0;
let reconnectAttempts = 0;

function log(level: "info" | "warn" | "error", ...args: unknown[]): void {
  console[level]("[worker]", ...args);
}

// Structural type for the logger Baileys accepts (any pino-compatible logger).
type WorkerLogger = NonNullable<Parameters<typeof makeWASocket>[0]["logger"]>;

function makeLogger(): WorkerLogger {
  const logger: WorkerLogger = {
    level: "warn",
    child: () => logger,
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: (...args: unknown[]) => log("warn", ...args),
    error: (...args: unknown[]) => log("error", ...args),
  };
  return logger;
}

function scheduleReconnect(db: SupabaseClient, session: string, reason: string): void {
  if (stopped) return;
  reconnectAttempts += 1;
  const delay = Math.min(MAX_RECONNECT_DELAY_MS, 2 ** (reconnectAttempts - 1) * 1_000);
  log("warn", `${reason}; reconnecting in ${delay}ms`);
  setTimeout(() => {
    void connectToWhatsApp(db, session);
  }, delay);
}

/**
 * Opens the WhatsApp connection and keeps it alive.
 * Concurrent calls are ignored and sockets from an older attempt are discarded
 * using the generation counter.
 */
export async function connectToWhatsApp(db: SupabaseClient, session: string): Promise<void> {
  if (connecting || stopped) return;
  connecting = true;
  const gen = ++generation;

  try {
    const { state, saveCreds } = await useSupabaseAuthState(db, session);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
      version,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, makeLogger()),
      },
      browser: Browsers.ubuntu("Chrome"),
      logger: makeLogger(),
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });

    setSocket(sock);
    attachInboundHandler(db, sock);

    sock.ev.on("creds.update", () => {
      if (gen !== generation) return;
      void saveCreds().catch((err: unknown) => {
        log("error", "saving credentials failed:", err instanceof Error ? err.message : "unknown");
      });
    });

    sock.ev.on("connection.update", (update) => {
      if (gen !== generation) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        void import("qrcode-terminal").then(({ default: qrcode }) => {
          qrcode.generate(qr, { small: true });
          log("info", "scan the QR code above to link WhatsApp, then leave the worker running");
        });
      }

      if (connection === "open") {
        connecting = false;
        reconnectAttempts = 0;
        log("info", "WhatsApp connected");
        return;
      }

      if (connection === "close") {
        setSocket(null);
        connecting = false;
        const statusCode = (
          lastDisconnect?.error as { output?: { statusCode?: number } } | undefined
        )?.output?.statusCode;

        if (statusCode === DisconnectReason.loggedOut) {
          log("error", "WhatsApp logged out; clearing the stored session so a restart can re-pair");
          void clearAuthState(db, session).finally(() => process.exit(1));
          return;
        }
        scheduleReconnect(db, session, `connection closed (status ${statusCode ?? "unknown"})`);
      }
    });
  } catch (err) {
    connecting = false;
    scheduleReconnect(
      db,
      session,
      `connect failed: ${err instanceof Error ? err.message : "unknown error"}`
    );
  }
}

/** Stops reconnecting and closes the socket (used on SIGTERM/SIGINT). */
export function stopConnecting(): void {
  stopped = true;
  setSocket(null);
}
