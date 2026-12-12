import test from "node:test";
import assert from "node:assert/strict";
import {
  campaignTypingDelayMs,
  classifyDisconnectSignal,
  classifySendFailure,
  effectiveInstanceDailyLimit,
} from "../src/lib/instance-health";

test("classifyDisconnectSignal identifies banned, restricted, logged out, and open states", () => {
  assert.equal(classifyDisconnectSignal({ state: "open" }).status, "connected");
  assert.equal(classifyDisconnectSignal({ state: "connecting" }).status, "connecting");

  const banned = classifyDisconnectSignal({
    state: "close",
    disconnectionReasonCode: 403,
  });
  assert.equal(banned.status, "banned");
  assert.equal(banned.code, 403);
  assert.match(banned.reason || "", /403/);

  const tempRestrict = classifyDisconnectSignal({
    state: "close",
    disconnectionReasonCode: 403,
    disconnectionObject: { error: { message: "Account temporarily banned due to spam" } },
  });
  assert.equal(tempRestrict.status, "restricted");
  assert.ok(tempRestrict.cooldownMs > 0);

  const loggedOut = classifyDisconnectSignal({
    state: "close",
    statusReason: 401,
  });
  assert.equal(loggedOut.status, "disconnected");
  assert.equal(loggedOut.kind, "logged_out");
  assert.match(loggedOut.reason || "", /401/);

  const refused = classifyDisconnectSignal({ state: "refused" });
  assert.equal(refused.status, "disconnected");
  assert.equal(refused.kind, "refused");
});

test("classifySendFailure isolates recipient errors from account ban/restriction/streak failures", () => {
  assert.equal(
    classifySendFailure({ upstreamStatus: 400, message: "WhatsApp provider (400): exists: false" }).action,
    "none",
  );
  assert.equal(
    classifySendFailure({ upstreamStatus: 403, message: "WhatsApp provider (403): Account banned" }).action,
    "ban",
  );
  assert.equal(
    classifySendFailure({ upstreamStatus: 429, message: "Too many messages, try again later" }).action,
    "restrict",
  );
  assert.equal(
    classifySendFailure({ upstreamStatus: 409, message: "Instance not connected" }).action,
    "disconnect",
  );
  assert.equal(
    classifySendFailure({ upstreamStatus: 503, message: "WhatsApp provider took too long" }).action,
    "streak",
  );
});

test("effectiveInstanceDailyLimit enforces gradual warm-up stages for new accounts", () => {
  const now = new Date("2026-12-08T12:00:00Z");
  assert.deepEqual(
    effectiveInstanceDailyLimit(100, true, new Date("2026-12-08T01:00:00Z"), now),
    { effectiveLimit: 20, warmupCap: 20, dayNumber: 1 },
  );
  assert.deepEqual(
    effectiveInstanceDailyLimit(100, true, new Date("2026-12-05T01:00:00Z"), now),
    { effectiveLimit: 35, warmupCap: 35, dayNumber: 4 },
  );
  assert.deepEqual(
    effectiveInstanceDailyLimit(100, true, new Date("2026-12-01T01:00:00Z"), now),
    { effectiveLimit: 60, warmupCap: 60, dayNumber: 8 },
  );
  assert.deepEqual(
    effectiveInstanceDailyLimit(100, true, new Date("2026-11-27T01:00:00Z"), now),
    { effectiveLimit: 100, warmupCap: 100, dayNumber: 12 },
  );
  assert.deepEqual(
    effectiveInstanceDailyLimit(150, true, new Date("2026-11-20T01:00:00Z"), now),
    { effectiveLimit: 150, warmupCap: null, dayNumber: 19 },
  );
  assert.deepEqual(
    effectiveInstanceDailyLimit(150, false, new Date("2026-12-08T01:00:00Z"), now),
    { effectiveLimit: 150, warmupCap: null, dayNumber: null },
  );
});

test("campaignTypingDelayMs adds bounded human composing delay", () => {
  const shortDelay = campaignTypingDelayMs({ type: "text", text: "Hi" }, () => 0);
  const longDelay = campaignTypingDelayMs({ type: "text", text: "A".repeat(400) }, () => 1);
  assert.ok(shortDelay >= 1000 && shortDelay <= 1200);
  assert.ok(longDelay >= 3500 && longDelay <= 4000);
});
