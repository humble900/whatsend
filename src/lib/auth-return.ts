/** Supabase can fall back to Site URL when a requested callback is not allowed. */
export function authReturnPath(href: string): string | null {
  const url = new URL(href);
  const hash = new URLSearchParams(url.hash.slice(1));
  const hasReturn = url.searchParams.has("code") || url.searchParams.has("error") || hash.has("access_token") || hash.has("error");
  if (!hasReturn) return null;
  const recovery = (hash.get("type") || url.searchParams.get("type")) === "recovery";
  return `${recovery ? "/auth/reset-password" : "/auth/callback"}${url.search}${url.hash}`;
}

type Result = { data: { session: unknown | null }; error: unknown };
type CallbackAuth = { getSession: () => Promise<Result>; exchangeCodeForSession: (code: string) => Promise<Result> };
export async function completeAuthReturn(auth: CallbackAuth, href: string): Promise<string> {
  const url = new URL(href), hash = new URLSearchParams(url.hash.slice(1));
  const target = (hash.get("type") || url.searchParams.get("type")) === "recovery" ? "/auth/reset-password" : "/dashboard";
  if (url.searchParams.has("error") || hash.has("error")) return "/auth?error=callback_failed";
  // The SDK waits for URL-session initialization, including implicit and PKCE.
  const current = await auth.getSession();
  if (current.error) return "/auth?error=callback_failed";
  if (current.data.session) return target;
  const code = url.searchParams.get("code");
  if (code) {
    const exchanged = await auth.exchangeCodeForSession(code);
    if (!exchanged.error && exchanged.data.session) return target;
  }
  // A token-looking fragment alone is never proof of a persisted session.
  return "/auth?error=callback_failed";
}
