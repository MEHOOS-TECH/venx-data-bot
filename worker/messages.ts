import type { WAMessage, WASocket } from "baileys";
import type { SupabaseClient } from "@supabase/supabase-js";
import { replyFor } from "../lib/bot";
import { sendWhatsAppText } from "./send";

const EVENT_SOURCE = "baileys";
const PHONE_PATTERN = /^\d{8,15}$/;
// direct chats only: groups, broadcasts, status and channels are never answered.
const NON_DIRECT_SUFFIXES = ["@g.us", "@broadcast", "@newsletter", "status@broadcast"];

/**
 * Resolves the phone (PN) address of a message sender.
 *
 * LID senders arrive with a @lid remoteJid. Baileys puts the matching phone
 * address in key.remoteJidAlt (WAMessageKey in baileys/lib/Types/Message.d.ts),
 * so read it from there — never derive a number from the @lid value itself.
 */
function resolvePhoneJid(msg: WAMessage): string | null {
  const candidates = [msg.key?.remoteJid, msg.key?.remoteJidAlt];
  for (const candidate of candidates) {
    if (candidate && candidate.endsWith("@s.whatsapp.net")) return candidate;
  }
  return null;
}

function phoneFromJid(jid: string): string {
  return jid.split("@")[0].split(":")[0];
}

function extractText(msg: WAMessage): string {
  const content = msg.message;
  if (!content) return "";
  if (typeof content.conversation === "string") return content.conversation;
  if (typeof content.extendedTextMessage?.text === "string") return content.extendedTextMessage.text;
  return "";
}

/**
 * Logs one line per received message, before any filter. The skip reason mirrors
 * the checks below, in the same order; it does not decide anything.
 */
function skipReason(msg: WAMessage, type: string): string {
  const messageId = msg.key?.id;
  const jid = msg.key?.remoteJid ?? "";
  const fromMe = Boolean(msg.key?.fromMe);

  if (type !== "notify") return `upsert_type_${type}`;
  if (!messageId) return "no_message_id";
  if (fromMe) return "from_me";
  if (NON_DIRECT_SUFFIXES.some((suffix) => jid.endsWith(suffix))) return "not_direct";
  const phoneJid = resolvePhoneJid(msg);
  if (!phoneJid) return "no_phone_address";
  if (!PHONE_PATTERN.test(phoneFromJid(phoneJid))) return "invalid_phone";
  return "none";
}

function logInbound(msg: WAMessage, type: string): void {
  const messageId = msg.key?.id;
  const jid = msg.key?.remoteJid ?? "";
  const fromMe = Boolean(msg.key?.fromMe);
  const server = jid.includes("@") ? jid.split("@")[1] : "none";
  const skip = skipReason(msg, type);

  // Last 4 digits of the resolved phone address only; never a full number.
  const phoneJid = resolvePhoneJid(msg);
  const phone = phoneJid ? phoneFromJid(phoneJid) : "";
  const sender = phone.length > 4 ? `***${phone.slice(-4)}` : "***";
  console.log(
    `[worker] inbound id=${messageId ?? "none"} sender=${sender} sender_type=${server} from_me=${fromMe} skip=${skip}`
  );
}

/**
 * Handles one inbound WhatsApp message.
 *
 * Ordering matters: the customer and conversation rows are written BEFORE the
 * event is recorded. The webhook version recorded the event first, so a failed
 * customer upsert left the message marked as seen and every retry was dropped
 * as a duplicate. Now a retry after a database failure still gets a reply, and
 * only a message that was fully stored is treated as a duplicate.
 */
export async function handleInboundMessage(
  db: SupabaseClient,
  msg: WAMessage
): Promise<void> {
  const messageId = msg.key?.id;
  const jid = msg.key?.remoteJid ?? "";
  const fromMe = Boolean(msg.key?.fromMe);

  // Direct chats only: skip groups, broadcasts, status and channels.
  if (!messageId || fromMe) return;
  if (NON_DIRECT_SUFFIXES.some((suffix) => jid.endsWith(suffix))) return;

  // LID senders resolve to their phone address via key.remoteJidAlt.
  const phoneJid = resolvePhoneJid(msg);
  if (!phoneJid) return; // no phone address on the message — leave it alone

  const phone = phoneFromJid(phoneJid);
  if (!PHONE_PATTERN.test(phone)) return;

  const text = extractText(msg);

  // 1. Create the customer on first contact.
  const { data: customer, error: customerError } = await db
    .from("customers")
    .upsert({ whatsapp_number: phone }, { onConflict: "whatsapp_number" })
    .select("id")
    .single();

  if (customerError || !customer) {
    console.error("customers upsert failed", customerError?.code);
    return;
  }

  // 2. Keep one conversation row per customer.
  const { data: existing, error: conversationReadError } = await db
    .from("conversations")
    .select("id")
    .eq("customer_id", customer.id)
    .maybeSingle();

  if (conversationReadError) {
    console.error("conversations read failed", conversationReadError.code);
    return;
  }

  const conversationWrite = existing
    ? await db
        .from("conversations")
        .update({ last_inbound_message_id: messageId, updated_at: new Date().toISOString() })
        .eq("id", existing.id)
    : await db
        .from("conversations")
        .insert({ customer_id: customer.id, last_inbound_message_id: messageId });

  if (conversationWrite.error) {
    console.error("conversations write failed", conversationWrite.error.code);
    return;
  }

  // 3. Only now record the event. webhook_events has a unique (source, event_id) constraint.
  const { error: eventError } = await db
    .from("webhook_events")
    .insert({ source: EVENT_SOURCE, event_id: messageId });

  if (eventError) {
    if (eventError.code === "23505") return; // already handled by an earlier delivery
    console.error("webhook_events insert failed", eventError.code);
    return;
  }

  // 4. Reply, queueing to the outbox if the WhatsApp send does not go through.
  const reply = replyFor(text);
  const sent = await sendWhatsAppText(`+${phone}`, reply);

  if (!sent) {
    const { error: outboxError } = await db
      .from("outbox_messages")
      .insert({ recipient: `+${phone}`, body: reply });
    if (outboxError) console.error("outbox_messages insert failed", outboxError.code);
  }

  await db
    .from("webhook_events")
    .update({ processed_at: new Date().toISOString() })
    .eq("source", EVENT_SOURCE)
    .eq("event_id", messageId);
}

/** Attaches the inbound handler to a connected socket. */
export function attachInboundHandler(
  db: SupabaseClient,
  socket: WASocket
): void {
  socket.ev.on("messages.upsert", ({ messages, type }) => {
    for (const msg of messages) logInbound(msg, type);
    if (type !== "notify") return; // ignore history/offline replays
    for (const msg of messages) {
      void handleInboundMessage(db, msg).catch((err: unknown) => {
        console.error("inbound handling failed", err instanceof Error ? err.message : "unknown");
      });
    }
  });
}
