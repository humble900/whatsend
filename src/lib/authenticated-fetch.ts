import { supabase } from "./supabase";
import { formatAuthError, isAuthServiceUnavailable } from "./auth-error";
export class AuthenticatedRequestError extends Error {
  constructor(message: string, public status: number, public data: Record<string, unknown>) { super(message); }
}

/** Always use the current Supabase session, including automatically refreshed tokens. */
export async function authenticatedFetch(input: string, init: RequestInit & { timeoutMs?:number } = {}) {
  if (!input.startsWith("/api/")) throw new Error("Authenticated requests must target this app.");
  let sessionTimer:ReturnType<typeof setTimeout>|undefined;
  const { data: { session }, error } = await Promise.race([
    supabase.auth.getSession(),
    new Promise<never>((_,reject)=>{sessionTimer=setTimeout(()=>reject(new Error('The sign-in check timed out. Please retry.')),15000);}),
  ]).finally(()=>clearTimeout(sessionTimer));
  if (error) {
    if (isAuthServiceUnavailable(error)) {
      throw new Error(formatAuthError(error, "Could not reach the sign-in service. Please try again."));
    }
    throw new Error("Please sign in to continue.");
  }
  if (!session) throw new Error("Please sign in to continue.");
  const {timeoutMs=45000,...requestInit}=init;
  const deadline=Number.isFinite(timeoutMs)?Math.min(120000,Math.max(1000,timeoutMs)):45000;
  const headers = new Headers(requestInit.headers);
  const signal = requestInit.signal ? AbortSignal.any([requestInit.signal, AbortSignal.timeout(deadline)]) : AbortSignal.timeout(deadline);
  headers.set("Authorization", `Bearer ${session.access_token}`);
  const performRequest = async () => {
    try { return await fetch(input, { ...requestInit, headers, signal, cache: "no-store" }); }
    catch (error) {
      if (signal.aborted) throw new Error("The connection timed out. Please check your network.");
      throw error;
    }
  };
  let response = await performRequest();
  // A session can expire between reading it and server verification. Refresh
  // once and retry the same request; send request IDs remain unchanged.
  if (response.status === 401) {
    const refreshed = await supabase.auth.refreshSession();
    if (refreshed.error && isAuthServiceUnavailable(refreshed.error)) {
      throw new Error(formatAuthError(refreshed.error, "Could not reach the sign-in service. Please try again."));
    }
    if (!refreshed.error && refreshed.data.session) {
      headers.set("Authorization", `Bearer ${refreshed.data.session.access_token}`);
      response = await performRequest();
    }
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new AuthenticatedRequestError(body.error || `Request failed (${response.status}).`, response.status, body);
  }
  return response;
}
