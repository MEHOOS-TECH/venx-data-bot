import { createClient } from "@supabase/supabase-js";

const PLACEHOLDER = "REPLACE_ME";

export function getSupabaseAdmin() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || key === PLACEHOLDER) {
    throw new Error("Supabase is not configured");
  }
  return createClient(url, key, { auth: { persistSession: false } });
}
