import test from "node:test";
import assert from "node:assert/strict";
import { authReturnPath, completeAuthReturn } from "../src/lib/auth-return";

test("landing fallback preserves implicit login and code callbacks on the same origin",()=>{
  assert.equal(authReturnPath("http://localhost:3456/#access_token=fixture&refresh_token=fixture"),"/auth/callback#access_token=fixture&refresh_token=fixture");
  assert.equal(authReturnPath("http://localhost:3456/?code=fixture&next=https://example.com"),"/auth/callback?code=fixture&next=https://example.com");
  assert.equal(authReturnPath("https://whatsend.example/#how-it-works"),null);
});
test("recovery fallback reaches password reset instead of dashboard",()=>{
  assert.equal(authReturnPath("http://localhost:3456/#access_token=fixture&type=recovery"),"/auth/reset-password#access_token=fixture&type=recovery");
});
test("a token fragment without a real SDK session cannot authenticate",async()=>{
  const auth={getSession:async()=>({data:{session:null},error:null}),exchangeCodeForSession:async()=>{throw Error("Must not exchange implicit tokens as codes");}};
  assert.equal(await completeAuthReturn(auth,"http://localhost:3456/auth/callback#access_token=fixture"),"/auth?error=callback_failed");
});
test("SDK-established sessions are used without exchanging an already-consumed code",async()=>{
  const auth={getSession:async()=>({data:{session:{user:{id:"fixture"}}},error:null}),exchangeCodeForSession:async()=>{throw Error("Code must not be reused");}};
  assert.equal(await completeAuthReturn(auth,"http://localhost:3456/auth/callback?code=fixture"),"/dashboard");
});
test("unhandled authorization code is exchanged and requires a resulting session",async()=>{
  let received="";
  const auth={getSession:async()=>({data:{session:null},error:null}),exchangeCodeForSession:async(code:string)=>{received=code;return {data:{session:{user:{id:"fixture"}}},error:null};}};
  assert.equal(await completeAuthReturn(auth,"http://localhost:3456/auth/callback?code=fixture"),"/dashboard");assert.equal(received,"fixture");
  assert.equal(await completeAuthReturn(auth,"http://localhost:3456/auth/callback?code=fixture&type=recovery"),"/auth/reset-password");
});
test("provider errors win over an older browser session and never become external redirects",async()=>{
  const auth={getSession:async()=>{throw Error("Provider error must be handled first");},exchangeCodeForSession:async()=>{throw Error("No exchange");}};
  assert.equal(await completeAuthReturn(auth,"http://localhost:3456/auth/callback#error=access_denied&next=https://example.com"),"/auth?error=callback_failed");
});
