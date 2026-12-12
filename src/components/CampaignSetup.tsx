"use client";
import { useEffect, useState, useRef } from "react";
import { authenticatedFetch } from "@/lib/authenticated-fetch";
import TimezoneSelect from "./TimezoneSelect";
import CampaignMessageEditor, { type CampaignVariant } from "./CampaignMessageEditor";

export default function CampaignSetup({
  campaign,
  mode,
  onSaved,
  onDirtyChange,
}: {
  campaign: any;
  mode: "message" | "schedule" | "launch";
  onSaved: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [variants, setVariants] = useState<CampaignVariant[]>(() =>
    campaign.variants?.length
      ? campaign.variants.map((item: any) => ({
          ...item,
          payload: item.payload || { type: "text", text: item.spintaxTemplate },
        }))
      : [
          {
            id: crypto.randomUUID(),
            label: "Variant A",
            weight: 100,
            spintaxTemplate: campaign.spintaxTemplate || "",
            payload: { type: "text", text: campaign.spintaxTemplate || "" },
          },
        ]
  );
  const [timezone, setTimezone] = useState(
    campaign.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone
  );
  const [start, setStart] = useState(campaign.sendingWindows?.[0]?.start || "09:00");
  const [end, setEnd] = useState(campaign.sendingWindows?.[0]?.end || "17:00");
  const [min, setMin] = useState(campaign.customDelayMin || 15);
  const [max, setMax] = useState(campaign.customDelayMax || 45);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedNotice, setSavedNotice] = useState("");
  const [variantMode, setVariantMode] = useState(campaign.variantMode || "round_robin");
  const [preparingAttachment, setPreparingAttachment] = useState(false);

  const queuedCount = campaign.analytics?.queued ?? 0;
  const failedCount = campaign.analytics?.failed ?? 0;
  const uncertainCount = campaign.analytics?.uncertain ?? 0;
  const isDraft = campaign.status === "draft";
  const isStartedMessageEdit =
    mode === "message" &&
    (campaign.status === "paused" || (campaign.status === "completed" && failedCount > 0));
  const [requeueFailed, setRequeueFailed] = useState(
    campaign.status === "completed" && failedCount > 0
  );

  const snapshot = { variants, variantMode, timezone, start, end, min, max };
  const baseline = useRef(snapshot);
  const dirty =
    mode === "message"
      ? variants !== baseline.current.variants || variantMode !== baseline.current.variantMode
      : mode === "schedule"
        ? [timezone, start, end, min, max].some(
            (value, index) =>
              value !==
              [
                baseline.current.timezone,
                baseline.current.start,
                baseline.current.end,
                baseline.current.min,
                baseline.current.max,
              ][index]
          )
        : false;

  useEffect(
    () => onDirtyChange?.(dirty || preparingAttachment),
    [dirty, preparingAttachment, onDirtyChange]
  );

  const discard = () => {
    const stored = baseline.current;
    if (mode === "message") {
      setVariants(stored.variants);
      setVariantMode(stored.variantMode);
    } else {
      setTimezone(stored.timezone);
      setStart(stored.start);
      setEnd(stored.end);
      setMin(stored.min);
      setMax(stored.max);
    }
    setError("");
    setSavedNotice("");
  };

  useEffect(() => setSavedNotice(""), [variants, variantMode, requeueFailed]);

  const submitWith = async (resumeAfterSave = false) => {
    setBusy(true);
    setError("");
    setSavedNotice("");
    try {
      if (mode === "launch") {
        await authenticatedFetch(`/api/campaigns/${campaign.id}/launch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ consentConfirmed: consent }),
        });
        await onSaved();
        baseline.current = snapshot;
        onDirtyChange?.(false);
        setSavedNotice("Campaign queued for the worker.");
        return;
      }

      const body =
        mode === "message"
          ? {
              variants: variants.map((item) => ({
                ...item,
                spintaxTemplate: item.payload.type === "text" ? item.payload.text : "",
              })),
              spintaxTemplate:
                variants[0]?.payload.type === "text" ? variants[0].payload.text : "",
              variantMode,
              ...(isStartedMessageEdit
                ? {
                    requeueFailed: campaign.status === "completed" ? true : requeueFailed,
                    resumeAfterSave,
                  }
                : {}),
            }
          : {
              timezone,
              sendingWindows: [{ start, end }],
              delayMode: "custom",
              customDelayMin: min,
              customDelayMax: max,
            };

      const res = await authenticatedFetch(`/api/campaigns/${campaign.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await res.json().catch(() => ({}));
      await onSaved();
      baseline.current = snapshot;
      onDirtyChange?.(false);

      if (isStartedMessageEdit) {
        const count = typeof result.updatedCount === "number" ? result.updatedCount : 0;
        setSavedNotice(
          resumeAfterSave
            ? `Updated ${count} recipient message${count === 1 ? "" : "s"} and resumed the campaign.`
            : `Updated ${count} queued recipient message${count === 1 ? "" : "s"}.`
        );
      } else if (mode === "schedule" && !isDraft) {
        setSavedNotice("Schedule updated. Active and queued sends will use the new settings.");
      } else {
        setSavedNotice("Changes saved.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save setup.");
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    await submitWith(false);
  };

  const hasTargets = queuedCount > 0 || ((campaign.status === "completed" || requeueFailed) && failedCount > 0);
  const canSubmit =
    !busy &&
    !preparingAttachment &&
    (mode === "launch"
      ? isDraft && consent
      : mode === "schedule"
        ? campaign.status !== "cancelled"
        : isDraft || (isStartedMessageEdit && hasTargets));

  return (
    <form onSubmit={submit} className={mode === "message" ? "campaign-message-form" : "profile-card"}>
      {mode === "message" && isStartedMessageEdit && (
        <div className="mb-4 rounded-xl border border-[#c8dac3] bg-[#f3faf5] p-4 text-sm text-[#14251d] space-y-2.5">
          <p>
            Editing this sequence updates{" "}
            <strong>{queuedCount.toLocaleString()}</strong> queued recipient
            {queuedCount === 1 ? "" : "s"}
            {failedCount > 0 && (campaign.status === "completed" || requeueFailed)
              ? ` and re-queues ${failedCount.toLocaleString()} failed recipient${failedCount === 1 ? "" : "s"}`
              : ""}
            . Messages already sent, delivered, or skipped will not be resent.
          </p>
          {failedCount > 0 && campaign.status === "paused" && (
            <label className="flex items-center gap-2 text-xs font-medium text-[#14251d] cursor-pointer">
              <input
                type="checkbox"
                checked={requeueFailed}
                onChange={(event) => setRequeueFailed(event.target.checked)}
                className="w-4 h-4 accent-[#146c43]"
              />
              Re-queue {failedCount.toLocaleString()} failed recipient{failedCount === 1 ? "" : "s"} with the updated message
            </label>
          )}
          {uncertainCount > 0 && (
            <p className="text-xs text-amber-800">
              {uncertainCount.toLocaleString()} deliver{uncertainCount === 1 ? "y needs" : "ies need"} review before resuming. You can still save message edits while paused.
            </p>
          )}
        </div>
      )}

      {mode === "message" && (
        <fieldset disabled={busy}>
          <CampaignMessageEditor
            campaignId={campaign.id}
            variants={variants}
            onChange={setVariants}
            distribution={variantMode}
            onDistributionChange={setVariantMode}
            onPreparingAttachment={setPreparingAttachment}
          />
        </fieldset>
      )}

      {mode === "schedule" && (
        <fieldset disabled={busy || campaign.status === "cancelled"} className="min-w-0">
          <TimezoneSelect value={timezone} onChange={setTimezone} />
          <div className="profile-fields">
            <label className="profile-field">
              <span>Window start</span>
              <input type="time" value={start} onChange={(event) => setStart(event.target.value)} required />
            </label>
            <label className="profile-field">
              <span>Window end</span>
              <input type="time" value={end} onChange={(event) => setEnd(event.target.value)} required />
            </label>
          </div>
          <div className="profile-fields">
            <label className="profile-field">
              <span>Minimum interval (seconds)</span>
              <input type="number" min={1} max={300} value={min} onChange={(event) => setMin(Number(event.target.value))} />
            </label>
            <label className="profile-field">
              <span>Maximum interval (seconds)</span>
              <input type="number" min={1} max={300} value={max} onChange={(event) => setMax(Number(event.target.value))} />
            </label>
          </div>
          {min < 10 && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-3">
              Anti-ban tip: Delays under 10 seconds sharply increase WhatsApp restriction risk. Recommended: 15–45 seconds.
            </p>
          )}
          <p className="text-sm text-muted-foreground mb-4">
            These settings apply to campaigns. Direct inbox replies are sent immediately.
          </p>
        </fieldset>
      )}

      {mode === "launch" && (
        <>
          <h2>Launch campaign</h2>
          <p className="text-sm text-muted-foreground my-4">
            {campaign.totalContacts} recipients. Messages follow the saved schedule and per-account campaign limits.
          </p>
          <label className="flex items-start gap-3 mb-5 text-sm">
            <input
              type="checkbox"
              checked={consent}
              onChange={(event) => setConsent(event.target.checked)}
              required
              className="mt-1"
            />
            I confirm that every recipient opted in to these messages and that opt-out requests will be honored.
          </label>
        </>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button className="profile-button" disabled={!canSubmit}>
          {busy
            ? "Saving…"
            : mode === "launch"
              ? "Launch campaign"
              : campaign.status === "completed" && isStartedMessageEdit
                ? "Save & Re-queue"
                : "Save changes"}
        </button>

        {isStartedMessageEdit && (
          <button
            type="button"
            className="profile-button"
            disabled={!canSubmit || uncertainCount > 0}
            onClick={() => void submitWith(true)}
          >
            {busy ? "Saving…" : campaign.status === "completed" ? "Save & Relaunch Failed" : "Save & Resume"}
          </button>
        )}

        {dirty && (
          <button
            type="button"
            disabled={busy || preparingAttachment}
            className="campaign-editor-button"
            onClick={discard}
          >
            Discard changes
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="app-error mt-4">
          {error}
        </p>
      )}
      {savedNotice && (
        <p role="status" className="profile-feedback">
          {savedNotice}
        </p>
      )}
    </form>
  );
}
