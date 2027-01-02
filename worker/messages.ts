import type { WAMessage, WASocket } from "baileys";
import type { SupabaseClient } from "@supabase/supabase-js";
import { replyFor } from "../lib/bot";
import { sendWhatsAppText } from "./send";

const EVENT_SOURCE = "baileys";
const PHONE_PATTERN = /^\\d{8,15}$/;
const NON_DIRECT_SUFFIXES = ["@g.us", "@broadcast", "@newsletter", "status@broadcast"];
const BUY_DATA_PROMPT = "Send the MTN number to receive 1 GB for GHS 5.";
const PAYMENT_STARTED_REPLY = "Approve the MoMo prompt on your phone to complete payment.";
const PAYMENT_FAILED_REPLY = "Sorry, payment could not start. Please try again later.";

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

function normalizeGhanaNumber(input: string): string | null {
  const digits = input.replace(/[\\s().-]/g, "").replace(/^\\+/, "");
  const local = digits.startsWith("233") ? digits.slice(3) : digits.startsWith("0") ? digits.slice(1) : digits;
  if (!/^(?:2[0-9]|5[0-9])\\d{7}$/.test(local)) return null;
  return `+233${local}`;
}

async function sendReply(db: SupabaseClient, phone: string, message: string): Promise<void> {
  const sent = await sendWhatsAppText(`+${phone}`, message);
  if (!sent) {
    const { error } = await db.from("outbox_messages").insert({ recipient: `+${phone}`, body: message });
    if (error) console.error("outbox_messages insert failed", error.code);
  }
}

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
  const phoneJid = resolvePhoneJid(msg);
  const phone = phoneJid ? phoneFromJid(phoneJid) : "";
  const sender = phone.length > 4 ? `***${phone.slice(-4)}` : "***";
  console.log(
    `[worker] inbound id=${messageId ?? "none"} sender=${sender} sender_type=${server} from_me=${fromMe} skip=${skip}`
  );
}

export async function handleInboundMessage(
  db: SupabaseClient,
  msg: WAMessage
): Promise<void> {
  const messageId = msg.key?.id;
  const jid = msg.key?.remoteJid ?? "";
  const fromMe = Boolean(msg.key?.fromMe);
  if (!messageId || fromMe) return;
  if (NON_DIRECT_SUFFIXES.some((suffix) => jid.endsWith(suffix))) return;
  const phoneJid = resolvePhoneJid(msg);
  if (!phoneJid) return;
  const phone = phoneFromJid(phoneJid);
  if (!PHONE_PATTERN.test(phone)) return;
  const text = extractText(msg).trim();

  const { data: customer, error: customerError } = await db
    .from("customers")
    .upsert({ whatsapp_number: phone }, { onConflict: "whatsapp_number" })
    .select("id")
    .single();
  if (customerError || !customer) {
    console.error("customers upsert failed", customerError?.code);
    return;
  }

  const { data: existing, error: conversationReadError } = await db
    .from("conversations")
    .select("id, state")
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
        .insert({ customer_id: customer.id, last_inbound_message_id: messageId, state: null });
  if (conversationWrite.error) {
    console.error("conversations write failed", conversationWrite.error.code);
    return;
  }

  const { error: eventError } = await db
    .from("webhook_events")
    .insert({ source: EVENT_SOURCE, event_id: messageId });
  if (eventError) {
    if (eventError.code === "23505") return;
    console.error("webhook_events insert failed", eventError.code);
    return;
  }

  const conversationState = existing?.state;
  let reply: string;
  if (conversationState === "awaiting_number") {
    const beneficiary = normalizeGhanaNumber(text);
    if (!beneficiary) {
      reply = "Please send a valid Ghana MTN number, for example 0241234567.";
    } else {
      const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\\/$/, "");
      try {
        if (!appUrl) throw new Error("Payment app URL is not configured");
        const response = await fetch(`${appUrl}/api/payments/start`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: beneficiary, network: "mtn", amount_pesewas: 500 }),
        });
        if (!response.ok) throw new Error("Payment start request failed");
        reply = PAYMENT_STARTED_REPLY;
        await db.from("conversations").update({ state: null, updated_at: new Date().toISOString() }).eq("customer_id", customer.id);
      } catch {
        reply = PAYMENT_FAILED_REPLY;
        await db.from("conversations").update({ state: null, updated_at: new Date().toISOString() }).eq("customer_id", customer.id);
      }
    }
  } else if (text === "1") {
    reply = BUY_DATA_PROMPT;
    const { error: stateError } = await db
      .from("conversations")
      .update({ state: "awaiting_number", updated_at: new Date().toISOString() })
      .eq("customer_id", customer.id);
    if (stateError) {
      console.error("conversation state update failed", stateError.code);
      reply = "Sorry, I couldn't start your order. Please try again later.";
    }
  } else {
    reply = replyFor(text);
  }

  await sendReply(db, phone, reply);
  await db
    .from("webhook_events")
    .update({ processed_at: new Date().toISOString() })
    .eq("source", EVENT_SOURCE)
    .eq("event_id", messageId);
}

export function attachInboundHandler(
  db: SupabaseClient,
  socket: WASocket
): void {
  socket.ev.on("messages.upsert", ({ messages, type }) => {
    for (const msg of messages) logInbound(msg, type);
    if (type !== "notify") return;
    for (const msg of messages) {
      void handleInboundMessage(db, msg).catch((err: unknown) => {
        console.error("inbound handling failed", err instanceof Error ? err.message : "unknown");
      });
    }
  });
}
