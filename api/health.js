const { sendJson } = require("../lib/voice");

module.exports = async function handler(req, res) {
  if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "method_not_allowed" });
  const configured = !!(
    process.env.PINKORI_KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL
  ) && !!(
    process.env.PINKORI_KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN
  );
  return sendJson(res, configured ? 200 : 503, {
    ok: configured,
    service: "PINKORI Voice Chat",
    signaling: "http-polling",
    transport: "webrtc",
    storage: configured ? "configured" : "missing",
    error: configured ? undefined : "redis_environment_variables_missing"
  });
};
