import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NETWORKS = new Set(["mtn", "vod", "tgo"]);

type PaystackChargeResponse = {
  status?: boolean;
  message?: string;
  data?: {
    status?: string;
  };
};

export async function POST(request: Request) {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) {
    return NextResponse.json({ error: "Payment service is not configured" }, { status: 500 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const input = body as Record<string, unknown>;
  const phone = input.phone;
  const network = input.network;
  const amountPesewas = input.amount_pesewas;

  if (
    typeof phone !== "string" ||
    !/^\+233\d{9}$/.test(phone) ||
    typeof network !== "string" ||
    !NETWORKS.has(network) ||
    typeof amountPesewas !== "number" ||
    !Number.isSafeInteger(amountPesewas) ||
    amountPesewas <= 0
  ) {
    return NextResponse.json(
      { error: "phone must be +233 followed by 9 digits, network must be mtn, vod, or tgo, and amount_pesewas must be a positive integer" },
      { status: 400 },
    );
  }

  const reference = `VNX-${randomUUID()}`;
  const email = `${phone.slice(1)}@example.com`;

  let supabase;
  try {
    supabase = getSupabaseAdmin();
  } catch {
    return NextResponse.json({ error: "Payment storage is not configured" }, { status: 500 });
  }

  const { error: insertError } = await supabase.from("payments").insert({
    provider_reference: reference,
    amount: amountPesewas,
    currency: "GHS",
    status: "pending",
  });

  if (insertError) {
    console.error("[payment start] Payment insert failed:", insertError.message);
    return NextResponse.json({ error: "Could not create payment" }, { status: 500 });
  }

  let paystackPayload: unknown;
  try {
    const response = await fetch("https://api.paystack.co/charge", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        email,
        amount: amountPesewas,
        currency: "GHS",
        reference,
        mobile_money: { phone, provider: network },
      }),
      cache: "no-store",
    });

    const responseText = await response.text();
    try {
      paystackPayload = JSON.parse(responseText) as unknown;
    } catch {
      paystackPayload = { message: responseText || "Paystack returned an empty response" };
    }

    const result = paystackPayload as PaystackChargeResponse;
    if (!response.ok || result?.status !== true) {
      const { error: updateError } = await supabase
        .from("payments")
        .update({ status: "failed", raw_payload: paystackPayload })
        .eq("provider_reference", reference);

      if (updateError) {
        console.error("[payment start] Could not mark failed payment:", updateError.message);
      }

      return NextResponse.json({ error: "Paystack could not start the payment" }, { status: 502 });
    }

    return NextResponse.json(
      { reference, status: result.data?.status ?? "pending" },
      { status: 200 },
    );
  } catch (error) {
    const failure = {
      error: error instanceof Error ? error.message : "Paystack request failed",
    };
    const { error: updateError } = await supabase
      .from("payments")
      .update({ status: "failed", raw_payload: failure })
      .eq("provider_reference", reference);

    if (updateError) {
      console.error("[payment start] Could not mark failed payment:", updateError.message);
    }

    console.error("[payment start] Paystack request failed:", failure.error);
    return NextResponse.json({ error: "Paystack could not start the payment" }, { status: 502 });
  }
}
