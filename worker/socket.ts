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

    // With WA_PAIRING_NUMBER set, link by typing a code on the phone instead of
    // scanning a QR. WhatsApp wants the number as digits with the country code.
    const pairingNumber = process.env.WA_PAIRING_NUMBER?.replace(/\D/g, "");
    let pairingRequested = false;

    sock.ev.on("connection.update", (update) => {
      if (gen !== generation) return;
      const { connection, lastDisconnect, qr } = update;

      // The first QR event means the socket is ready to request a pairing code.
      // One code per connection; a reconnect requests a fresh one.
      if (qr && pairingNumber && !state.creds.account) {
        if (!pairingRequested) {
          pairingRequested = true;
          void sock
            .requestPairingCode(pairingNumber)
            .then((code) => log("info", `WhatsApp pairing code: ${code}`))
            .catch((err: unknown) => {
              pairingRequested = false;
              log("error", "pairing code request failed:", err instanceof Error ? err.message : "unknown");
            });
        }
      } else if (qr) {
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
