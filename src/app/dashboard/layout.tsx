import { Suspense, type ReactNode } from "react";
import DashboardShell from "@/components/DashboardShell";
import { AccountProvider } from "@/components/AccountProvider";
import "./dashboard.css";

// DashboardShell gates child segments behind client-side session loading, so
// individual dashboard pages cannot be validated as instant server shells.
export const instant = false;

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return <Suspense fallback={<div className="app-loading" role="status">Loading your workspace…</div>}><AccountProvider><DashboardShell>{children}</DashboardShell></AccountProvider></Suspense>;
}
