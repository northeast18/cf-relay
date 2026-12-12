// Cryptographic helpers & inbound request verification

const enc = new TextEncoder();

export async function hmac(key, msg) {
  const k = await crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}

export const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
export const b64 = (b) => btoa(String.fromCharCode(...b));

/** Constant-time string comparison to mitigate timing attacks. */
export function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function splitCsv(val) {
  return (val || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Verify GitHub X-Hub-Signature-256 header. */
export async function verifyGithub(req, body, env, overrideSecret = "") {
  const sig = req.headers.get("x-hub-signature-256") || "";
  const secret = overrideSecret || env.GITHUB_SECRET;
  if (!secret || !sig) return false;
  const expected = "sha256=" + hex(await hmac(secret, body));
  return same(sig, expected);
}

/**
 * Verify non-GitHub inbound requests.
 * Supports:
 * 1) authMode === "open": no credential required
 * 2) HMAC signature: x-relay-timestamp + x-relay-signature (using per-source secret or RELAY_SECRET)
 * 3) Static token: Authorization: Bearer <token> / x-relay-token / ?token=<token>
 */
export async function verifyInbound(req, url, body, env, opts = {}) {
  const authMode = opts.authMode || "";
  const reqId = req.headers.get("x-request-id") || req.headers.get("x-delivery-id") || "";

  if (authMode === "open") {
    return { ok: true, dedup: reqId ? `open:${reqId}` : null };
  }

  const sig = req.headers.get("x-relay-signature") || "";
  const ts = req.headers.get("x-relay-timestamp") || "";

  if (authMode === "hmac" || (!authMode && (sig || ts))) {
    const hmacSecret = opts.secret || env.RELAY_SECRET;
    if (!hmacSecret) return { ok: false, reason: "未配置 HMAC 密钥" };
    if (!/^\d{10}$/.test(ts)) return { ok: false, reason: "缺时间戳或格式不对" };
    const skew = Number(env.MAX_SKEW || 300);
    if (Math.abs(Date.now() / 1000 - Number(ts)) > skew) {
      return { ok: false, reason: "时间戳过期" };
    }
    const expected = hex(await hmac(hmacSecret, `${ts}.${body}`));
    if (!same(sig, expected)) return { ok: false, reason: "签名不对" };
    return { ok: true, dedup: `sig:${sig}` };
  }

  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const headerToken = (req.headers.get("x-relay-token") || "").trim();
  const queryToken = (url.searchParams.get("token") || "").trim();
  const token = bearer || headerToken || queryToken;
  const expectedToken = opts.secret || env.RELAY_INBOUND_TOKEN;

  if (!expectedToken) {
    return { ok: false, reason: "未配置接入 Token" };
  }
  if (!token || !same(token, expectedToken)) {
    return { ok: false, reason: "Token 不对" };
  }

  return { ok: true, dedup: reqId ? `tok:${reqId}` : null };
}
