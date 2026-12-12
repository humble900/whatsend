"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { authReturnPath } from "@/lib/auth-return";

export default function AuthReturnBridge() {
  const router = useRouter();
  useEffect(() => {
    const path = authReturnPath(window.location.href);
    if (path) router.replace(path);
  }, [router]);
  return null;
}
