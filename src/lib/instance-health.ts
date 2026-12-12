import type { OutboundPayload } from "./messaging-contracts";

export type InstanceHealthStatus = "connected" | "connecting" | "disconnected" | "restricted" | "banned";

export interface DisconnectClassification {
  status: InstanceHealthStatus;
  kind: "connected" | "connecting" | "banned" | "restricted" | "logged_out" | "conflict" | "session_error" | "refused" | "disconnected";
  reason: string | null;
  code: number | null;
  cooldownMs: number;
}

export type SendFailureClassification =
  | { action: "ban"; status: "banned"; reason: string; cooldownMs: 0; countTowardStreak: false }
  | { action: "restrict"; status: "restricted"; reason: string; cooldownMs: number; countTowardStreak: false }
  | { action: "disconnect"; status: "disconnected"; reason: string; cooldownMs: 0; countTowardStreak: false }
  | { action: "streak"; countTowardStreak: true }
  | { action: "none"; countTowardStreak: false };

const RESTRICTED_RE = /temporar(?:y|ily)\s+(?:ban|restrict|block|suspend|lock)|rate[\s_-]?limit|too many|try again later|cooldown|spam|restricted|slow down|quota|blocked from sending/i;
const BANNED_RE = /\b(banned|ban|suspended|forbidden|permanently)\b|blocked by whatsapp|cannot use whatsapp|not allowed to use whatsapp|account.*disabled|violat/i;
const DISCONNECTED_RE = /not connected|connection closed|logged out|session.*closed|qr.*required|stream errored|restart required|no session|instance.*not found/i;
const RECIPIENT_OR_PAYLOAD_RE = /exists.*false|not registered|not on whatsapp|invalid jid|invalid number|invalid input|no lid|group membership|opted out/i;

function safeJsonParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function parseCode(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && /^\d{3}$/.test(value.trim())) return Number(value.trim());
  return null;
}

function extractErrorText(raw: unknown): string {
  if (!raw) return "";
  if (typeof raw === "string") {
    const parsed = raw.trim().startsWith("{") ? safeJsonParse(raw) : null;
    return parsed ? extractErrorText(parsed) : raw;
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const parts = [
      obj.message,
      obj.reason,
      obj.error && typeof obj.error === "object" ? extractErrorText(obj.error) : obj.error,
      obj.output && typeof obj.output === "object" ? extractErrorText(obj.output) : obj.output,
      obj.response && typeof obj.response === "object" ? extractErrorText(obj.response) : obj.response,
      obj.data && typeof obj.data === "object" ? extractErrorText(obj.data) : undefined,
    ]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0);
    return parts.join(" — ");
  }
  return "";
}

function buildReason(prefix: string, code: number | null, detail: string): string {
  const clean = detail.replace(/\s+/g, " ").trim().slice(0, 180);
  const tag = code ? ` (${code})` : "";
  if (!clean || clean.toLowerCase() === String(code)) return `${prefix}${tag}.`;
  return `${prefix}${tag}: ${clean}`;
}

export function classifyDisconnectSignal(input: {
  state?: string | null;
  statusReason?: unknown;
  disconnectionReasonCode?: unknown;
  disconnectionObject?: unknown;
  message?: unknown;
}): DisconnectClassification {
  const state = input.state === "refused" ? "close" : input.state ?? "close";
  if (state === "open") {
    return { status: "connected", kind: "connected", reason: null, code: null, cooldownMs: 0 };
  }
  if (state === "connecting") {
    return { status: "connecting", kind: "connecting", reason: null, code: null, cooldownMs: 0 };
  }

  const parsedObj = typeof input.disconnectionObject === "string"
    ? safeJsonParse(input.disconnectionObject) ?? input.disconnectionObject
    : input.disconnectionObject;
  const obj = parsedObj && typeof parsedObj === "object" ? (parsedObj as Record<string, any>) : null;

  const code =
    parseCode(input.disconnectionReasonCode) ??
    parseCode(input.statusReason) ??
    parseCode(obj?.error?.output?.statusCode) ??
    parseCode(obj?.output?.statusCode) ??
    parseCode(obj?.statusCode);

  const detail = [
    extractErrorText(input.message),
    extractErrorText(parsedObj),
    typeof input.statusReason === "string" && !/^\d{3}$/.test(input.statusReason.trim()) ? input.statusReason : "",
  ]
    .filter(Boolean)
    .join(" — ");

  if (code === 429 || code === 420 || RESTRICTED_RE.test(detail)) {
    return {
      status: "restricted",
      kind: "restricted",
      reason: buildReason("Account temporarily restricted or rate-limited by WhatsApp", code, detail),
      code,
      cooldownMs: 30 * 60 * 1000,
    };
  }

  if (code === 403 || code === 402 || BANNED_RE.test(detail)) {
    return {
      status: "banned",
      kind: "banned",
      reason: buildReason("WhatsApp banned or blocked this number", code, detail),
      code,
      cooldownMs: 0,
    };
  }

  if (code === 401 || /logged.?out|401/.test(detail)) {
    return {
      status: "disconnected",
      kind: "logged_out",
      reason: buildReason("Session logged out on device — check WhatsApp on your phone before reconnecting", code ?? 401, detail),
      code: code ?? 401,
      cooldownMs: 0,
    };
  }

  if (code === 440 || /conflict|replaced/i.test(detail)) {
    return {
      status: "disconnected",
      kind: "conflict",
      reason: "WhatsApp session was replaced by another login (440).",
      code: 440,
      cooldownMs: 0,
    };
  }

  if (code === 500 || code === 411 || /bad.?session|mismatch/i.test(detail)) {
    return {
      status: "disconnected",
      kind: "session_error",
      reason: buildReason("WhatsApp session needs re-pairing", code, detail),
      code,
      cooldownMs: 0,
    };
  }

  if (input.state === "refused") {
    return {
      status: "disconnected",
      kind: "refused",
      reason: buildReason("WhatsApp refused the connection — verify account status on WhatsApp", code, detail),
      code,
      cooldownMs: 0,
    };
  }

  return {
    status: "disconnected",
    kind: "disconnected",
    reason: detail ? buildReason("Disconnected", code, detail) : null,
    code,
    cooldownMs: 0,
  };
}

export function classifySendFailure(input: {
  upstreamStatus?: number;
  message?: string;
}): SendFailureClassification {
  const code = input.upstreamStatus ?? 500;
  const detail = input.message || "";

  if (RECIPIENT_OR_PAYLOAD_RE.test(detail)) {
    return { action: "none", countTowardStreak: false };
  }

  if (code === 429 || RESTRICTED_RE.test(detail)) {
    return {
      action: "restrict",
      status: "restricted",
      reason: buildReason("Sending temporarily restricted / rate-limited", code, detail),
      cooldownMs: 30 * 60 * 1000,
      countTowardStreak: false,
    };
  }

  if ((code === 403 && !/api.?key|invalid token/i.test(detail)) || BANNED_RE.test(detail)) {
    return {
      action: "ban",
      status: "banned",
      reason: buildReason("Account banned or blocked while sending", code, detail),
      cooldownMs: 0,
      countTowardStreak: false,
    };
  }

  if (DISCONNECTED_RE.test(detail)) {
    return {
      action: "disconnect",
      status: "disconnected",
      reason: buildReason("Connection lost while sending", code, detail),
      cooldownMs: 0,
      countTowardStreak: false,
    };
  }

  if (code === 400 || code === 404) {
    return { action: "none", countTowardStreak: false };
  }

  return { action: "streak", countTowardStreak: true };
}

export function warmupCapForAge(
  anchorDate: Date | string | null | undefined,
  now = new Date(),
): { dayNumber: number; cap: number | null } | null {
  if (!anchorDate) return null;
  const started = new Date(anchorDate);
  if (Number.isNaN(started.getTime())) return null;
  const dayNumber = Math.max(1, Math.floor((now.getTime() - started.getTime()) / 86400000) + 1);
  if (dayNumber <= 2) return { dayNumber, cap: 20 };
  if (dayNumber <= 5) return { dayNumber, cap: 35 };
  if (dayNumber <= 9) return { dayNumber, cap: 60 };
  if (dayNumber <= 13) return { dayNumber, cap: 100 };
  return { dayNumber, cap: null };
}

export function effectiveInstanceDailyLimit(
  configuredDailyLimit: number,
  warmupEnabled: boolean,
  anchorDate: Date | string | null | undefined,
  now = new Date(),
): { effectiveLimit: number; warmupCap: number | null; dayNumber: number | null } {
  const cleanLimit = Math.max(1, Math.trunc(configuredDailyLimit || 50));
  if (!warmupEnabled) {
    return { effectiveLimit: cleanLimit, warmupCap: null, dayNumber: null };
  }
  const stage = warmupCapForAge(anchorDate, now);
  if (!stage) {
    return { effectiveLimit: cleanLimit, warmupCap: null, dayNumber: null };
  }
  return {
    effectiveLimit: stage.cap !== null ? Math.min(cleanLimit, stage.cap) : cleanLimit,
    warmupCap: stage.cap,
    dayNumber: stage.dayNumber,
  };
}

export function campaignTypingDelayMs(
  payload: OutboundPayload,
  random = Math.random,
): number {
  const length =
    payload.type === "text"
      ? payload.text.length
      : payload.type === "media"
        ? (payload.caption?.length || 25)
        : 30;
  return Math.round(1000 + Math.min(2500, length * 18) + random() * 500);
}
