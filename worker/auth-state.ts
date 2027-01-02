import {
  BufferJSON,
  initAuthCreds,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
  type SignalKeyStore,
} from "baileys";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Baileys auth state stored in Supabase so the WhatsApp session survives
 * worker restarts and redeploys.
 *
 * Table: whatsapp_auth_state (see worker/schema.sql)
 *   session    text  -- WA_SESSION_NAME, lets one project hold several sessions
 *   key        text  -- "creds" or "<signal type>:<id>"
 *   value      jsonb -- Buffer-safe JSON (Baileys BufferJSON)
 *   updated_at timestamptz
 */
const TABLE = "whatsapp_auth_state";
const CREDS_KEY = "creds";

function encode(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, BufferJSON.replacer));
}

function decode<T>(value: unknown): T {
  return JSON.parse(JSON.stringify(value), BufferJSON.reviver) as T;
}

function keyOf(type: string, id: string): string {
  return `${type}:${id}`;
}

function idOf(type: string, key: string): string {
  return key.slice(type.length + 1);
}

export async function clearAuthState(db: SupabaseClient, session: string): Promise<void> {
  const { error } = await db.from(TABLE).delete().eq("session", session);
  if (error) console.error("Failed to clear stored auth state", error.code);
}

export async function useSupabaseAuthState(
  db: SupabaseClient,
  session: string
): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }> {
  const readValue = async (key: string): Promise<unknown> => {
    const { data, error } = await db
      .from(TABLE)
      .select("value")
      .eq("session", session)
      .eq("key", key)
      .maybeSingle();
    if (error) throw new Error(`Failed to read auth state (${error.code ?? "unknown"})`);
    return data?.value ?? null;
  };

  const writeValue = async (key: string, value: unknown): Promise<void> => {
    const { error } = await db.from(TABLE).upsert(
      { session, key, value: encode(value), updated_at: new Date().toISOString() },
      { onConflict: "session,key" }
    );
    if (error) throw new Error(`Failed to save auth state (${error.code ?? "unknown"})`);
  };

  const deleteValues = async (keys: string[]): Promise<void> => {
    if (keys.length === 0) return;
    const { error } = await db.from(TABLE).delete().eq("session", session).in("key", keys);
    if (error) throw new Error(`Failed to delete auth state (${error.code ?? "unknown"})`);
  };

  const storedCreds = await readValue(CREDS_KEY);
  const creds: AuthenticationCreds =
    storedCreds === null ? initAuthCreds() : decode<AuthenticationCreds>(storedCreds);

  const keys: SignalKeyStore = {
    async get(type, ids) {
      const found: { [id: string]: unknown } = {};
      if (ids.length === 0) return found as { [id: string]: SignalDataTypeMap[typeof type] };

      const { data, error } = await db
        .from(TABLE)
        .select("key, value")
        .eq("session", session)
        .in("key", ids.map((id) => keyOf(type, id)));
      if (error) throw new Error(`Failed to read auth keys (${error.code ?? "unknown"})`);

      for (const row of data ?? []) {
        found[idOf(type, row.key as string)] = decode(row.value);
      }
      return found as { [id: string]: SignalDataTypeMap[typeof type] };
    },

    async set(data) {
      const rows: { session: string; key: string; value: unknown; updated_at: string }[] = [];
      const deletions: string[] = [];
      const now = new Date().toISOString();

      for (const [type, entries] of Object.entries(data as Record<string, Record<string, unknown>>)) {
        if (!entries) continue;
        for (const [id, value] of Object.entries(entries)) {
          if (value === null || value === undefined) {
            deletions.push(keyOf(type, id));
          } else {
            rows.push({ session, key: keyOf(type, id), value: encode(value), updated_at: now });
          }
        }
      }

      if (rows.length > 0) {
        const { error } = await db.from(TABLE).upsert(rows, { onConflict: "session,key" });
        if (error) throw new Error(`Failed to save auth keys (${error.code ?? "unknown"})`);
      }
      await deleteValues(deletions);
    },

    async clear() {
      await clearAuthState(db, session);
    },
  };

  return {
    state: { creds, keys },
    saveCreds: async () => {
      await writeValue(CREDS_KEY, creds);
    },
  };
}
