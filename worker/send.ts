import type { WASocket } from "baileys";

let activeSocket: WASocket | null = null;

/** Called by the connection manager whenever the socket opens or closes. */
export function setSocket(socket: WASocket | null): void {
  activeSocket = socket;
}

export function isConnected(): boolean {
  return Boolean(activeSocket?.user);
}

/** Accepts "+2348012345678", "2348012345678" or a full JID. */
export function toJid(to: string): string {
  const trimmed = to.trim();
  if (trimmed.endsWith("@s.whatsapp.net")) return trimmed;
  return `${trimmed.replace(/\D/g, "")}@s.whatsapp.net`;
}

/**
 * Sends a text message over the connected Baileys socket.
 * Returns false when the socket is down or the send throws, so callers can
 * fall back to the outbox.
 */
export async function sendWhatsAppText(to: string, text: string): Promise<boolean> {
  const socket = activeSocket;
  if (!socket || !socket.user) {
    console.error("[worker] not connected; cannot send message");
    return false;
  }
  try {
    await socket.sendMessage(toJid(to), { text });
    return true;
  } catch (err) {
    console.error("[worker] send failed:", err instanceof Error ? err.message : "unknown");
    return false;
  }
}
