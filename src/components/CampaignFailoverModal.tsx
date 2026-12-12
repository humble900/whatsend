"use client";
import { useEffect, useState } from "react";
import { AlertTriangle, Check, Loader2, ShieldCheck, X } from "lucide-react";
import { authenticatedFetch } from "@/lib/authenticated-fetch";
import { matchesPhoneSearch } from "@/lib/phone-search";

interface AccountOption {
  id: string;
  name: string;
  phoneNumber: string | null;
  status: string;
  dailyLimit: number;
}

export default function CampaignFailoverModal({
  campaignId,
  campaignStatus,
  unavailableQueuedCount,
  unavailableFailedCount,
  missingOutboxCount,
  onClose,
  onReassigned,
}: {
  campaignId: string;
  campaignStatus: string;
  unavailableQueuedCount: number;
  unavailableFailedCount: number;
  missingOutboxCount: number;
  onClose: () => void;
  onReassigned: (notice: string) => Promise<void>;
}) {
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [includeFailed, setIncludeFailed] = useState(unavailableQueuedCount === 0 && unavailableFailedCount > 0);
  const [includeMissingLeads, setIncludeMissingLeads] = useState(unavailableQueuedCount === 0 && missingOutboxCount > 0);
  const [resumeAfterReassign, setResumeAfterReassign] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    authenticatedFetch(`/api/campaigns/${campaignId}/senders`)
      .then((res) => res.json())
      .then((data) => {
        if (!alive) return;
        const connected = ((data.accounts || []) as AccountOption[]).filter(
          (a) => a.status === "connected",
        );
        setAccounts(connected);
        if (connected.length === 1) {
          setSelected(new Set([connected[0].id]));
        }
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : "Could not load accounts.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [campaignId]);

  const filtered = accounts.filter((a) =>
    matchesPhoneSearch(query, { phone: a.phoneNumber, names: [a.name] }),
  );

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected.size || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      if (campaignStatus === "running") {
        await authenticatedFetch(`/api/campaigns/${campaignId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "paused" }),
        });
      }
      const res = await authenticatedFetch(`/api/campaigns/${campaignId}/reassign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetInstanceIds: [...selected],
          includeFailed,
          includeMissingLeads,
          resumeAfterReassign,
        }),
      });
      const data = await res.json();
      const parts: string[] = [];
      if (data.reassignedCount > 0) parts.push(`Reassigned ${data.reassignedCount} unsent recipient(s).`);
      if (data.recoveredMissingCount > 0) parts.push(`Queued ${data.recoveredMissingCount} recovered lead(s).`);
      if (data.status === "running") parts.push("Campaign resumed.");
      await onReassigned(parts.join(" ") || "Campaign sending accounts updated.");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reassign campaign.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl border border-gray-200 max-w-lg w-full shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-gray-900">Continue Campaign with Healthy Numbers</h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Already-contacted recipients are preserved and will never be messaged twice.
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-900 flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <strong>Anti-ban protection active:</strong> Reassigned sends automatically follow the replacement number&apos;s warm-up daily limit, randomized pacing, and sending windows.
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-semibold text-gray-700 block">Select replacement connected number(s)</label>
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name or +1 phone..."
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-green-500"
            />
            <div className="max-h-44 overflow-y-auto border border-gray-200 rounded-xl divide-y divide-gray-100">
              {loading ? (
                <div className="p-4 flex items-center justify-center text-xs text-gray-500 gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" /> Loading connected numbers…
                </div>
              ) : !filtered.length ? (
                <p className="p-4 text-xs text-gray-500 text-center">
                  No connected numbers available. Connect a new number in Numbers first.
                </p>
              ) : (
                filtered.map((acc) => (
                  <label
                    key={acc.id}
                    className={`flex items-center justify-between gap-3 px-3.5 py-2.5 cursor-pointer text-sm ${
                      selected.has(acc.id) ? "bg-green-50" : "hover:bg-gray-50"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={selected.has(acc.id)}
                        onChange={() => toggle(acc.id)}
                        className="w-4 h-4 accent-green-600 rounded"
                      />
                      <div className="min-w-0">
                        <p className="font-medium text-gray-900 truncate">{acc.name}</p>
                        <p className="text-xs text-gray-400 font-mono">
                          {acc.phoneNumber ? `+${acc.phoneNumber}` : "No number"} · {acc.dailyLimit}/day cap
                        </p>
                      </div>
                    </div>
                    {selected.has(acc.id) && <Check className="w-4 h-4 text-green-600 shrink-0" />}
                  </label>
                ))
              )}
            </div>
          </div>

          <div className="space-y-2 text-xs text-gray-700">
            {unavailableQueuedCount > 0 && (
              <p className="text-gray-600">
                • <strong>{unavailableQueuedCount}</strong> queued recipient(s) will move from unavailable numbers.
              </p>
            )}
            {unavailableFailedCount > 0 && (
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeFailed}
                  onChange={(e) => setIncludeFailed(e.target.checked)}
                  className="w-4 h-4 accent-green-600 rounded"
                />
                <span>Also retry <strong>{unavailableFailedCount}</strong> failed attempt(s) from the unavailable number</span>
              </label>
            )}
            {missingOutboxCount > 0 && (
              <label className="flex items-start gap-2 cursor-pointer rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-amber-900">
                <input
                  type="checkbox"
                  checked={includeMissingLeads}
                  onChange={(e) => setIncludeMissingLeads(e.target.checked)}
                  className="w-4 h-4 accent-amber-600 rounded mt-0.5 shrink-0"
                />
                <span>
                  Queue <strong>{missingOutboxCount}</strong> campaign lead(s) whose send record was previously deleted.
                  <span className="block text-[11px] text-amber-800 mt-0.5">
                    Remove anyone you know was already contacted from the Leads tab first so they are not messaged twice.
                  </span>
                </span>
              </label>
            )}
            <label className="flex items-center gap-2 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={resumeAfterReassign}
                onChange={(e) => setResumeAfterReassign(e.target.checked)}
                className="w-4 h-4 accent-green-600 rounded"
              />
              <span>Resume campaign immediately after reassigning</span>
            </label>
          </div>

          {error && (
            <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!selected.size || submitting}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-green-600 text-white hover:bg-green-700 disabled:opacity-50 flex items-center gap-1.5"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {resumeAfterReassign ? "Reassign & Resume" : "Reassign Senders"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
