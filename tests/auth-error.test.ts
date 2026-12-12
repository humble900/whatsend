import test from "node:test";
import assert from "node:assert/strict";
import { formatAuthError, isAuthServiceUnavailable } from "../src/lib/auth-error";
import { authenticatedFetch } from "../src/lib/authenticated-fetch";
import { supabase } from "../src/lib/supabase";

test("detects network and timeout auth failures as service unavailability", () => {
  assert.equal(isAuthServiceUnavailable({ name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 }), true);
  assert.equal(isAuthServiceUnavailable(new DOMException("signal timed out", "TimeoutError")), true);
  assert.equal(isAuthServiceUnavailable({ name: "AuthApiError", message: "Upstream error", status: 503 }), true);
  assert.equal(isAuthServiceUnavailable({ name: "AuthApiError", message: "Invalid login credentials", status: 400 }), false);
});

test("formats network/timeout failures clearly while preserving credential errors", () => {
  const unavailable = "Could not reach the sign-in service. Check your connection and try again.";
  assert.equal(formatAuthError({ name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 }), unavailable);
  assert.equal(formatAuthError(new DOMException("signal timed out", "TimeoutError")), unavailable);
  assert.equal(formatAuthError({ name: "AuthApiError", message: "Invalid login credentials", status: 400 }), "Invalid login credentials");
  assert.equal(formatAuthError(null, "Fallback error"), "Fallback error");
});

test("authenticatedFetch surfaces sign-in service errors instead of masking them as signed-out", async () => {
  const originalGetSession = supabase.auth.getSession.bind(supabase.auth);
  try {
    supabase.auth.getSession = async () => ({
      data: { session: null },
      error: { name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 } as never,
    });
    await assert.rejects(
      authenticatedFetch("/api/account"),
      /Could not reach the sign-in service\. Check your connection and try again\./
    );

    supabase.auth.getSession = async () => ({ data: { session: null }, error: null });
    await assert.rejects(authenticatedFetch("/api/account"), /Please sign in to continue\./);
  } finally {
    supabase.auth.getSession = originalGetSession;
  }
});
