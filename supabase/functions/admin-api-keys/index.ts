import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = (Deno.env.get("ALLOWED_ORIGINS") || "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

function corsHeaders(origin: string | null) {
  const headers: Record<string, string> = {
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "600",
  };
  if (origin && allowedOrigins.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function reply(body: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const allowedScopes = new Set([
  "releases:read",
  "releases:write",
  "artists:read",
  "webhooks:read",
]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");

  if (req.method === "OPTIONS") {
    if (origin && !allowedOrigins.includes(origin)) {
      return new Response("Origin not allowed", { status: 403, headers: corsHeaders(null) });
    }
    return new Response("ok", { headers: corsHeaders(origin) });
  }
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405, origin);

  // Browser requests must originate from an explicitly configured deployment URL.
  // Requests without Origin are allowed for trusted server-to-server administration.
  if (origin && (!allowedOrigins.length || !allowedOrigins.includes(origin))) {
    return reply({ error: "Origin not allowed" }, 403, null);
  }
  if (!req.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return reply({ error: "Content-Type must be application/json" }, 415, origin);
  }

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey || !allowedOrigins.length) {
    return reply({ error: "Server configuration is incomplete" }, 500, origin);
  }

  const authHeader = req.headers.get("Authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return reply({ error: "Authentication required" }, 401, origin);
  const token = match[1].trim();
  if (!token || token.length > 8192) return reply({ error: "Invalid session" }, 401, origin);

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "mtunez-distribution-admin-api-keys" } },
  });
  const { data: authData, error: authError } = await admin.auth.getUser(token);
  if (authError || !authData.user) return reply({ error: "Invalid session" }, 401, origin);

  const { data: grant, error: grantError } = await admin
    .from("admin_users").select("user_id").eq("user_id", authData.user.id).maybeSingle();
  if (grantError || !grant) return reply({ error: "Administrator access required" }, 403, origin);

  let body: { action?: string; label?: string; scopes?: unknown; id?: string };
  try {
    const raw = await req.text();
    if (raw.length > 8192) return reply({ error: "Request body too large" }, 413, origin);
    body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return reply({ error: "Invalid JSON body" }, 400, origin);
    }
  } catch {
    return reply({ error: "Invalid JSON body" }, 400, origin);
  }

  if (body.action === "list") {
    const { data, error } = await admin.from("api_keys")
      .select("id,label,key_prefix,scopes,created_at,last_used_at,revoked_at")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) return reply({ error: "Could not load API keys" }, 500, origin);
    return reply({ keys: data ?? [] }, 200, origin);
  }

  if (body.action === "create") {
    const label = typeof body.label === "string" ? body.label.trim() : "";
    if (!label || label.length > 80) {
      return reply({ error: "Key name must be between 1 and 80 characters" }, 400, origin);
    }
    if (body.scopes !== undefined && (!Array.isArray(body.scopes) || body.scopes.length > allowedScopes.size)) {
      return reply({ error: "Invalid permissions list" }, 400, origin);
    }
    const requested = Array.isArray(body.scopes) ? body.scopes : ["releases:read"];
    if (requested.some((scope) => typeof scope !== "string" || !allowedScopes.has(scope))) {
      return reply({ error: "One or more permissions are not allowed" }, 400, origin);
    }
    const scopes = [...new Set(requested as string[])];
    if (!scopes.length) return reply({ error: "Select at least one permission" }, 400, origin);

    const random = new Uint8Array(32);
    crypto.getRandomValues(random);
    const secret = "mtz_live_" + Array.from(random).map((b) => b.toString(16).padStart(2, "0")).join("");
    const keyHash = await sha256(secret);
    const prefix = secret.slice(0, 16);
    const { error } = await admin.from("api_keys").insert({
      label, key_prefix: prefix, key_hash: keyHash, scopes, created_by: authData.user.id,
    });
    if (error) return reply({ error: "Could not create API key" }, 500, origin);
    return reply({ key: secret, message: "Copy this key now. It cannot be shown again." }, 201, origin);
  }

  if (body.action === "revoke") {
    if (typeof body.id !== "string" || !uuidPattern.test(body.id)) {
      return reply({ error: "A valid API key ID is required" }, 400, origin);
    }
    const { data, error } = await admin.from("api_keys")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", body.id).is("revoked_at", null)
      .select("id").maybeSingle();
    if (error) return reply({ error: "Could not revoke API key" }, 500, origin);
    if (!data) return reply({ error: "Active API key not found" }, 404, origin);
    return reply({ success: true }, 200, origin);
  }

  return reply({ error: "Unknown action" }, 400, origin);
});
