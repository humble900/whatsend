type AuthLikeError = {
  name?: unknown;
  message?: unknown;
  status?: unknown;
  __isAuthError?: unknown;
};

const NETWORK_ERROR_PATTERN = /failed to fetch|fetch failed|networkerror|network request failed|load failed|signal timed out|timed out|aborted/i;

/** Returns true when an auth failure was caused by network/service unavailability rather than invalid credentials. */
export function isAuthServiceUnavailable(cause: unknown): boolean {
  if (!cause || typeof cause !== "object") return false;
  const err = cause as AuthLikeError;
  if (err.name === "AuthRetryableFetchError" || err.name === "TimeoutError" || err.name === "AbortError") return true;
  if (typeof err.status === "number" && (err.status === 0 || err.status >= 500)) return true;
  return typeof err.message === "string" && NETWORK_ERROR_PATTERN.test(err.message);
}

/** Formats Supabase and network auth errors into clear user-facing messages. */
export function formatAuthError(cause: unknown, fallback = "Authentication failed"): string {
  if (isAuthServiceUnavailable(cause)) {
    return "Could not reach the sign-in service. Check your connection and try again.";
  }
  if (cause && typeof cause === "object" && "message" in cause && typeof (cause as AuthLikeError).message === "string") {
    const message = ((cause as AuthLikeError).message as string).trim();
    if (message) return message;
  }
  return fallback;
}
