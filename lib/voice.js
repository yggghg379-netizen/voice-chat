const crypto = require("crypto");

function sendJson(res, status, data) {
  res.status(status).setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(data));
}

function allowedOrigins() {
  const values = [
    "https://pinkori.vercel.app",
    "https://pinkori-mobile-client.vercel.app",
    process.env.PINKORI_WEB_CLIENT_ORIGIN,
    process.env.PINKORI_MOBILE_CLIENT_ORIGIN
  ].filter(Boolean).flatMap(value => value.split(","));
  return [...new Set(values.map(value => {
    try { return new URL(value.trim()).origin; } catch (_) { return ""; }
  }).filter(Boolean))];
}

function cors(req, res) {
  const origin = req.headers.origin || "";
  if (origin && allowedOrigins().includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization,Content-Type");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return true;
  }
  return false;
}

async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  let raw = "";
  for await (const chunk of req) raw += chunk;
  try { return JSON.parse(raw || "{}"); } catch (_) { return {}; }
}

async function redis(command) {
  const url = process.env.PINKORI_KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.PINKORI_KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error("redis_not_configured");
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(command)
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || "redis_request_failed");
  return data.result;
}

async function requireUser(req, res) {
  const header = String(req.headers.authorization || "");
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!/^[A-Za-z0-9_-]{30,100}$/.test(token)) {
    sendJson(res, 401, { ok: false, error: "invalid_token" });
    return null;
  }
  try {
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const sessionRaw = await redis(["GET", "pinkori:api-session:" + tokenHash]);
    if (!sessionRaw) {
      sendJson(res, 401, { ok: false, error: "session_expired" });
      return null;
    }
    const session = JSON.parse(sessionRaw);
    const discordId = String(session.discordId || "");
    if (!/^\d{17,20}$/.test(discordId)) {
      sendJson(res, 401, { ok: false, error: "invalid_session" });
      return null;
    }
    const accountRaw = await redis(["GET", "pinkori:account:discord:" + discordId]);
    if (!accountRaw) {
      sendJson(res, 401, { ok: false, error: "account_not_found" });
      return null;
    }
    return { id: discordId, account: JSON.parse(accountRaw) };
  } catch (_) {
    sendJson(res, 503, { ok: false, error: "auth_or_storage_unavailable" });
    return null;
  }
}

async function isFriend(userId, peerId) {
  const result = await redis(["SISMEMBER", "pinkori:friends:" + userId, String(peerId)]);
  return Number(result) === 1;
}

module.exports = { sendJson, cors, readBody, redis, requireUser, isFriend };
