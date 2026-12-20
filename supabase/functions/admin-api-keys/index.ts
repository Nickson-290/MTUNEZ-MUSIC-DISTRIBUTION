import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return reply({ error: "Server configuration is incomplete" }, 500);

  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "");
  if (!token) return reply({ error: "Authentication required" }, 401);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const { data: authData, error: authError } = await admin.auth.getUser(token);
  if (authError || !authData.user) return reply({ error: "Invalid session" }, 401);

  const { data: grant, error: grantError } = await admin
    .from("admin_users").select("user_id").eq("user_id", authData.user.id).maybeSingle();
  if (grantError || !grant) return reply({ error: "Administrator access required" }, 403);

  let body: { action?: string; label?: string; scopes?: string[]; id?: string };
  try { body = await req.json(); } catch { return reply({ error: "Invalid JSON body" }, 400); }

  if (body.action === "list") {
    const { data, error } = await admin.from("api_keys")
      .select("id,label,key_prefix,scopes,created_at,last_used_at,revoked_at")
      .order("created_at", { ascending: false });
    if (error) return reply({ error: "Could not load API keys" }, 500);
    return reply({ keys: data ?? [] });
  }

  if (body.action === "create") {
    const label = (body.label || "").trim().slice(0, 80);
    const allowedScopes = ["releases:read", "releases:write", "artists:read", "webhooks:read"];
    const scopes = Array.isArray(body.scopes)
      ? [...new Set(body.scopes.filter((s) => allowedScopes.includes(s)))]
      : ["releases:read"];
    if (!label) return reply({ error: "Give this API key a name" }, 400);
    if (!scopes.length) return reply({ error: "Select at least one valid permission" }, 400);

    const random = new Uint8Array(32);
    crypto.getRandomValues(random);
    const secret = "mtz_live_" + Array.from(random).map((b) => b.toString(16).padStart(2, "0")).join("");
    const keyHash = await sha256(secret);
    const prefix = secret.slice(0, 16);
    const { error } = await admin.from("api_keys").insert({
      label, key_prefix: prefix, key_hash: keyHash, scopes, created_by: authData.user.id,
    });
    if (error) return reply({ error: "Could not create API key" }, 500);
    // The full secret is returned only once. It is not stored in plaintext.
    return reply({ key: secret, message: "Copy this key now. It cannot be shown again." }, 201);
  }

  if (body.action === "revoke") {
    if (!body.id) return reply({ error: "API key ID is required" }, 400);
    const { error } = await admin.from("api_keys")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", body.id).is("revoked_at", null);
    if (error) return reply({ error: "Could not revoke API key" }, 500);
    return reply({ success: true });
  }

  return reply({ error: "Unknown action" }, 400);
});
