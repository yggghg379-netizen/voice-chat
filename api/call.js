const { sendJson, cors, readBody, redis, requireUser, isFriend } = require("../lib/voice");
const crypto = require("crypto");

const TTL = 120;
const callKey = id => "pinkori:voice:call:" + id;
const activeKey = id => "pinkori:voice:active:" + id;
const eventKey = (callId, userId) => "pinkori:voice:events:" + callId + ":" + userId;

async function readCall(id) {
  const raw = await redis(["GET", callKey(id)]);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (_) { return null; }
}

async function saveCall(call) {
  await redis(["SET", callKey(call.id), JSON.stringify(call), "EX", TTL]);
}

async function pushEvent(call, recipientId, event) {
  const key = eventKey(call.id, recipientId);
  await redis(["LPUSH", key, JSON.stringify(event)]);
  await redis(["LTRIM", key, "0", "49"]);
  await redis(["EXPIRE", key, TTL]);
}

async function releaseCall(call) {
  await redis(["DEL", activeKey(call.callerId)]);
  await redis(["DEL", activeKey(call.recipientId)]);
}

function peerFor(call, userId) {
  if (userId === call.callerId) return call.recipientId;
  if (userId === call.recipientId) return call.callerId;
  return "";
}

module.exports = async function handler(req, res) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method_not_allowed" });
  const user = await requireUser(req, res);
  if (!user) return;

  try {
    const body = await readBody(req);
    const action = String(body.action || "");
    const callId = String(body.callId || "").slice(0, 80);

    if (action === "start") {
      const recipientId = String(body.recipientId || "");
      if (!/^\d{17,20}$/.test(recipientId) || recipientId === user.id)
        return sendJson(res, 400, { ok: false, error: "invalid_recipient" });
      if (!(await isFriend(user.id, recipientId)))
        return sendJson(res, 403, { ok: false, error: "voice_calls_require_an_accepted_friendship" });

      const existing = await redis(["GET", activeKey(user.id)]);
      if (existing) return sendJson(res, 409, { ok: false, error: "you_are_already_in_a_call" });
      const id = crypto.randomUUID();
      const call = {
        id, callerId: user.id, recipientId,
        callerName: String(user.account.username || user.account.globalName || "PINKORI user").slice(0, 40),
        status: "ringing", createdAt: Date.now()
      };
      const callerLock = await redis(["SET", activeKey(user.id), id, "NX", "EX", TTL]);
      if (!callerLock) return sendJson(res, 409, { ok: false, error: "you_are_already_in_a_call" });
      const recipientLock = await redis(["SET", activeKey(recipientId), id, "NX", "EX", TTL]);
      if (!recipientLock) {
        await redis(["DEL", activeKey(user.id)]);
        return sendJson(res, 409, { ok: false, error: "recipient_is_busy" });
      }
      await saveCall(call);
      await pushEvent(call, recipientId, { type: "incoming", callId: id, callerId: user.id, callerName: call.callerName });
      return sendJson(res, 200, { ok: true, call });
    }

    if (action === "incoming") {
      const activeCallId = await redis(["GET", activeKey(user.id)]);
      if (!activeCallId) return sendJson(res, 200, { ok: true, call: null, events: [] });
      const activeCall = await readCall(String(activeCallId));
      if (!activeCall || !peerFor(activeCall, user.id)) {
        await redis(["DEL", activeKey(user.id)]);
        return sendJson(res, 200, { ok: true, call: null, events: [] });
      }
      const peerId = peerFor(activeCall, user.id);
      if (activeCall.status === "ringing" && Date.now() - Number(activeCall.createdAt || 0) > 45000) {
        activeCall.status = "ended";
        activeCall.endReason = "missed";
        activeCall.endedAt = Date.now();
        await saveCall(activeCall);
        await pushEvent(activeCall, peerId, { type: "ended", callId: activeCall.id });
        await releaseCall(activeCall);
        return sendJson(res, 200, { ok: true, call: null, events: [] });
      }
      await redis(["EXPIRE", activeKey(user.id), TTL]);
      await redis(["EXPIRE", activeKey(peerId), TTL]);
      await redis(["EXPIRE", callKey(activeCall.id), TTL]);
      const rows = await redis(["LRANGE", eventKey(activeCall.id, user.id), "0", "49"]);
      await redis(["DEL", eventKey(activeCall.id, user.id)]);
      const events = (Array.isArray(rows) ? rows : []).map(value => {
        try { return JSON.parse(value); } catch (_) { return null; }
      }).filter(Boolean).reverse();
      return sendJson(res, 200, { ok: true, call: activeCall, events });
    }

    if (!callId) return sendJson(res, 400, { ok: false, error: "call_id_required" });
    const call = await readCall(callId);
    if (!call || !peerFor(call, user.id))
      return sendJson(res, 404, { ok: false, error: "call_not_found" });
    const peerId = peerFor(call, user.id);

    if (action === "poll") {
      if (call.status === "ringing" && Date.now() - Number(call.createdAt || 0) > 45000) {
        call.status = "ended";
        call.endReason = "missed";
        call.endedAt = Date.now();
        await saveCall(call);
        await pushEvent(call, peerId, { type: "ended", callId });
        await releaseCall(call);
        return sendJson(res, 200, { ok: true, call, events: [{ type: "ended", callId }] });
      }
      await redis(["EXPIRE", activeKey(user.id), TTL]);
      await redis(["EXPIRE", activeKey(peerId), TTL]);
      await redis(["EXPIRE", callKey(callId), TTL]);
      const rows = await redis(["LRANGE", eventKey(callId, user.id), "0", "49"]);
      await redis(["DEL", eventKey(callId, user.id)]);
      const events = (Array.isArray(rows) ? rows : []).map(value => {
        try { return JSON.parse(value); } catch (_) { return null; }
      }).filter(Boolean).reverse();
      return sendJson(res, 200, { ok: true, call, events });
    }

    if (action === "accept") {
      if (user.id !== call.recipientId || call.status !== "ringing")
        return sendJson(res, 403, { ok: false, error: "call_cannot_be_accepted" });
      call.status = "accepted";
      call.acceptedAt = Date.now();
      await saveCall(call);
      await pushEvent(call, peerId, { type: "accepted", callId });
      return sendJson(res, 200, { ok: true, call });
    }

    if (action === "signal") {
      if (!["offer", "answer", "ice"].includes(String(body.signalType)))
        return sendJson(res, 400, { ok: false, error: "invalid_signal_type" });
      const payload = body.payload;
      if (!payload || JSON.stringify(payload).length > 16000)
        return sendJson(res, 400, { ok: false, error: "invalid_signal_payload" });
      if (body.signalType !== "ice" && call.status !== "accepted")
        return sendJson(res, 409, { ok: false, error: "call_not_accepted" });
      await pushEvent(call, peerId, { type: "signal", signalType: body.signalType, payload });
      return sendJson(res, 200, { ok: true });
    }

    if (action === "decline" || action === "end") {
      call.status = "ended";
      call.endedAt = Date.now();
      call.endReason = action === "decline" ? "declined" : "ended";
      await pushEvent(call, peerId, { type: call.endReason, callId });
      await saveCall(call);
      await releaseCall(call);
      return sendJson(res, 200, { ok: true });
    }

    return sendJson(res, 400, { ok: false, error: "unknown_action" });
  } catch (error) {
    return sendJson(res, 503, { ok: false, error: error.message || "voice_service_unavailable" });
  }
};
