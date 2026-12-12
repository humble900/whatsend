"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { Loader2 } from "lucide-react";
import { completeAuthReturn } from "@/lib/auth-return";

export default function AuthCallbackPage() {
  const router = useRouter();
  const attempt = useRef<Promise<string> | null>(null);

  useEffect(() => {
    let live = true;
    attempt.current ||= completeAuthReturn(supabase.auth, window.location.href);
    void attempt.current.then(path => { if (live) router.replace(path); }).catch(() => { if (live) router.replace("/auth?error=callback_failed"); });
    return () => { live = false; };
  }, [router]);

  return (
    <div className="min-h-screen bg-[#fafbf7] flex items-center justify-center">
      <div className="text-center">
        <Loader2 className="w-8 h-8 text-[#146c43] animate-spin mx-auto mb-4" />
        <p role="status" className="text-[#58645a] text-sm">Signing you in…</p>
      </div>
    </div>
  );
}
