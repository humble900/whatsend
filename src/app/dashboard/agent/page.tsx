"use client";

import GroupDirectory from "@/components/GroupDirectory";
import Link from "next/link";
import { useEffect, useState } from "react";
import { authenticatedFetch } from "@/lib/authenticated-fetch";
import {
  Sparkles,
  Mic,
  Brain,
  ShieldCheck,
  Clock,
  CheckCircle2,
  Volume2,
  RefreshCw,
  Save,
  Bot,
  Activity,
  UserCheck,
  Smartphone,
  MessageSquare,
  X,
} from "lucide-react";

interface InstanceItem {
  id: string;
  name: string;
  phoneNumber: string | null;
  status: string;
}

interface AgentSettings {
  id?: string;
  instanceId?: string;
  aiEnabled: boolean;
  directRepliesEnabled: boolean;
  dailyReplyLimit: number;
  knowledgeText: string;
  allowedGroupJids: string[];
  voiceMode: "adaptive" | "text" | "voice";
  voiceEnabled: boolean;
  systemPrompt: string;
  voiceId: string;
  ttsProvider: string;
  sttProvider: string;
  dualReplyTextAndVoice: boolean;
  autoTranscribeIncomingVoice: boolean;
}

interface AgentTask {
  id: string;
  remoteJid: string;
  taskType: string;
  prompt: string;
  triggerAt: string;
  status: string;
  createdAt: string;
}

interface ContactMemory {
  id: string;
  remoteJid: string;
  category: string;
  key: string;
  value: string;
  confidenceScore: number;
}

interface AgentActivityLog {
  id: string;
  remoteJid: string;
  eventType: string;
  summary: string;
  details: Record<string, unknown>;
  createdAt: string;
}

const VOICES = [
  { id: "alloy", name: "Alloy", desc: "Neutral, balanced, and clear" },
  { id: "echo", name: "Echo", desc: "Warm, conversational, and natural" },
  { id: "fable", name: "Fable", desc: "Expressive, melodic, and articulate" },
  { id: "onyx", name: "Onyx", desc: "Deep, authoritative, and steady" },
  { id: "nova", name: "Nova", desc: "Energetic, bright, and friendly" },
  { id: "shimmer", name: "Shimmer", desc: "Gentle, calm, and empathetic" },
];

export default function AgentDashboardPage() {
  const [instances, setInstances] = useState<InstanceItem[]>([]);
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>("");
  const [settings, setSettings] = useState<AgentSettings | null>(null);
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [memories, setMemories] = useState<ContactMemory[]>([]);
  const [logs, setLogs] = useState<AgentActivityLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [previewText, setPreviewText] = useState("");
  const [previewVoice, setPreviewVoice] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewResult, setPreviewResult] = useState<{ text: string; audio: string | null } | null>(null);
  const [jobStats, setJobStats] = useState<{ status: string; count: number }[]>([]);
  const [error, setError] = useState("");
  const [capabilities, setCapabilities] = useState({
    textConfigured: false,
    voiceConfigured: false,
    runtimeEnabled: false,
  });
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [activeTab, setActiveTab] = useState<"voice" | "tasks" | "memory" | "logs">("voice");

  const loadData = async (instanceId?: string) => {
    try {
      setLoading(true);
      const url = instanceId ? `/api/settings/agent?instanceId=${instanceId}` : "/api/settings/agent";
      const res = await authenticatedFetch(url);
      const data = await res.json();

      setJobStats(data.jobs || []);
      if (data.capabilities) setCapabilities(data.capabilities);
      setError("");

      const nextInstances: InstanceItem[] = data.instances || [];
      setInstances(nextInstances);
      if (nextInstances.length === 0) {
        setSelectedInstanceId("");
        setSettings(null);
      } else if (!selectedInstanceId || instanceId) {
        setSelectedInstanceId(instanceId || nextInstances[0].id);
      }

      setSettings(data.settings ?? null);
      setTasks(data.tasks || []);
      setMemories(data.memories || []);
      setLogs(data.activityLogs || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load AI settings");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const handleInstanceChange = (id: string) => {
    setSelectedInstanceId(id);
    setPreviewResult(null);
    void loadData(id);
  };

  const runPreview = async () => {
    if (!selectedInstanceId || !previewText.trim() || previewBusy) return;
    setPreviewBusy(true);
    setError("");
    setPreviewResult(null);
    try {
      const response = await authenticatedFetch("/api/settings/agent/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instanceId: selectedInstanceId,
          requestId: crypto.randomUUID(),
          text: previewText,
          voice: previewVoice,
        }),
        timeoutMs: 120000,
      });
      setPreviewResult(await response.json());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Preview failed");
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleSaveSettings = async () => {
    if (!settings || !selectedInstanceId || saving) return;
    setSaving(true);
    setSaveSuccess(false);
    setError("");

    try {
      const dailyReplyLimit = Number.isFinite(settings.dailyReplyLimit)
        ? Math.max(1, Math.min(10000, Math.round(settings.dailyReplyLimit)))
        : 200;

      const res = await authenticatedFetch("/api/settings/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instanceId: selectedInstanceId,
          aiEnabled: settings.aiEnabled,
          voiceEnabled: settings.voiceEnabled,
          directRepliesEnabled: settings.directRepliesEnabled,
          dailyReplyLimit,
          knowledgeText: settings.knowledgeText || "",
          allowedGroupJids: settings.allowedGroupJids || [],
          voiceMode: settings.voiceMode || "adaptive",
          systemPrompt: settings.systemPrompt,
          voiceId: settings.voiceId,
          ttsProvider: settings.ttsProvider,
          sttProvider: settings.sttProvider,
          dualReplyTextAndVoice: settings.dualReplyTextAndVoice,
          autoTranscribeIncomingVoice: settings.autoTranscribeIncomingVoice,
        }),
      });

      if (res.ok) {
        setSaveSuccess(true);
        setTimeout(() => setSaveSuccess(false), 3000);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save AI settings");
    } finally {
      setSaving(false);
    }
  };

  const manage = async (action: "cancel_reminder" | "forget_memory", id: string) => {
    try {
      await authenticatedFetch("/api/settings/agent", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id }),
      });
      await loadData(selectedInstanceId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Operation failed");
    }
  };

  const getEventBadge = (type: string) => {
    const base = "px-2.5 py-0.5 text-xs font-semibold rounded-full border";
    switch (type) {
      case "voice_transcribed":
        return <span className={`${base} bg-blue-50 text-blue-800 border-blue-200`}>Voice In</span>;
      case "voice_synthesized":
        return <span className={`${base} bg-[#e6efdf] text-[#146c43] border-[#c8dac3]`}>Voice Out</span>;
      case "reasoning":
        return <span className={`${base} bg-purple-50 text-purple-800 border-purple-200`}>Reasoning</span>;
      case "action_gate":
        return <span className={`${base} bg-amber-50 text-amber-900 border-amber-200`}>Safety Gate</span>;
      case "human_handover":
        return <span className={`${base} bg-rose-50 text-rose-800 border-rose-200`}>Handover</span>;
      case "group_participation":
        return <span className={`${base} bg-teal-50 text-teal-800 border-teal-200`}>Group Trigger</span>;
      case "model_usage":
        return <span className={`${base} bg-[#f4f6f0] text-[#58645a] border-[#dde4da]`}>Model</span>;
      case "tool_call":
        return <span className={`${base} bg-[#eef3e9] text-[#146c43] border-[#c8dac3]`}>Tool</span>;
      default:
        return <span className={`${base} bg-[#f4f6f0] text-[#58645a] border-[#dde4da]`}>{type}</span>;
    }
  };

  const statusBadge = (() => {
    if (instances.length === 0) {
      return {
        label: "Connect a number",
        cls: "bg-[#f4f6f0] text-[#58645a] border-[#dde4da]",
      };
    }
    if (!capabilities.textConfigured) {
      return {
        label: "Provider required",
        cls: "bg-amber-50 text-amber-900 border-amber-200",
      };
    }
    if (!capabilities.runtimeEnabled) {
      return {
        label: "Worker disabled",
        cls: "bg-amber-50 text-amber-900 border-amber-200",
      };
    }
    if (settings?.aiEnabled) {
      return {
        label: capabilities.voiceConfigured ? "Active · Voice & Text" : "Active · Text only",
        cls: "bg-[#e6efdf] text-[#146c43] border-[#c8dac3]",
      };
    }
    return {
      label: "Paused",
      cls: "bg-[#f4f6f0] text-[#58645a] border-[#dde4da]",
    };
  })();

  if (loading && instances.length === 0 && !settings) {
    return (
      <div className="space-y-4 max-w-5xl" aria-busy="true" aria-label="Loading AI Agent">
        <div className="h-24 rounded-xl bg-white border border-[#dde4da] animate-pulse" />
        <div className="h-12 rounded-xl bg-white border border-[#dde4da] animate-pulse" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="h-80 rounded-xl bg-white border border-[#dde4da] animate-pulse" />
          <div className="h-80 rounded-xl bg-white border border-[#dde4da] animate-pulse" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-5xl text-[#14251d]">
      {error && (
        <div role="alert" className="app-error flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setError("")} className="text-xs font-medium underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {!capabilities.textConfigured && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          An administrator must configure an AI provider before replies can be enabled. Voice replies require OpenAI. You can still prepare your instructions and group selections below.
        </div>
      )}

      {/* Header Card */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-6 rounded-xl bg-white border border-[#dde4da]">
        <div className="flex items-start sm:items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-[#e6efdf] border border-[#c8dac3] flex items-center justify-center text-[#146c43] shrink-0">
            <Sparkles className="w-6 h-6" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-bold tracking-tight text-[#14251d]">AI Agent</h1>
              <span className={`px-2.5 py-0.5 text-xs font-semibold rounded-full border ${statusBadge.cls}`}>
                {statusBadge.label}
              </span>
            </div>
            <p className="text-sm text-[#62705e] mt-1">
              Reply automatically to customer messages and voice notes, manage reminders, and hand over to a human when requested.
            </p>
          </div>
        </div>

        {instances.length > 0 && (
          <div className="flex flex-col gap-1 shrink-0 min-w-[220px]">
            <label htmlFor="agent-instance-select" className="text-xs font-semibold text-[#62705e]">
              WhatsApp Number
            </label>
            <select
              id="agent-instance-select"
              aria-label="WhatsApp account"
              value={selectedInstanceId}
              onChange={(e) => handleInstanceChange(e.target.value)}
              className="bg-[#fafbf7] border border-[#dde4da] rounded-lg px-3 py-2 text-sm text-[#14251d] focus:outline-none focus:border-[#146c43] focus:ring-2 focus:ring-[#146c43]/20"
            >
              {instances.map((inst) => (
                <option key={inst.id} value={inst.id}>
                  {inst.name} {inst.phoneNumber ? `(+${inst.phoneNumber})` : ""} ({inst.status})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Empty state when no WhatsApp number is connected yet */}
      {instances.length === 0 ? (
        <div className="rounded-xl bg-white border border-[#dde4da] p-8 sm:p-10 text-center space-y-4">
          <div className="w-12 h-12 rounded-xl bg-[#e6efdf] border border-[#c8dac3] text-[#146c43] flex items-center justify-center mx-auto">
            <Smartphone className="w-6 h-6" />
          </div>
          <div className="max-w-md mx-auto space-y-1.5">
            <h2 className="text-lg font-semibold text-[#14251d]">Connect a WhatsApp number first</h2>
            <p className="text-sm text-[#62705e]">
              AI Agent settings, business knowledge, voice notes, and reply rules are configured per WhatsApp number. Connect a number to get started.
            </p>
          </div>
          <div>
            <Link
              href="/dashboard/instances"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#146c43] hover:bg-[#0a5130] text-white text-sm font-semibold transition-transform duration-150 ease-out active:scale-[0.98]"
            >
              <Smartphone className="w-4 h-4" />
              Go to Numbers
            </Link>
          </div>
        </div>
      ) : (
        <>
          {/* 24h Processing & Capability Bar */}
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white border border-[#dde4da] px-4 py-3 text-xs text-[#62705e]"
            aria-label="AI processing over the last 24 hours"
          >
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-semibold text-[#14251d]">Last 24 hours:</span>
              {jobStats.length === 0 ? (
                <span>No automated runs yet</span>
              ) : (
                jobStats.map((job) => (
                  <span
                    key={job.status}
                    className="inline-flex items-center gap-1 rounded-md bg-[#fafbf7] border border-[#dde4da] px-2 py-0.5 text-[#14251d]"
                  >
                    <span className="capitalize text-[#62705e]">{job.status.replace(/_/g, " ")}:</span>
                    <strong>{job.count}</strong>
                  </span>
                ))
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span>
                Runtime:{" "}
                <strong className={capabilities.runtimeEnabled ? "text-[#146c43]" : "text-amber-800"}>
                  {capabilities.runtimeEnabled ? "Enabled" : "Off"}
                </strong>
              </span>
              <span>
                Voice TTS:{" "}
                <strong className={capabilities.voiceConfigured ? "text-[#146c43]" : "text-[#62705e]"}>
                  {capabilities.voiceConfigured ? "Ready" : "Unavailable"}
                </strong>
              </span>
            </div>
          </div>

          {/* Navigation Tabs */}
          <div className="flex flex-wrap items-center gap-2 border-b border-[#dde4da] pb-3" role="tablist" aria-label="AI Agent sections">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "voice"}
              onClick={() => setActiveTab("voice")}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors duration-150 shrink-0 cursor-pointer ${
                activeTab === "voice"
                  ? "bg-[#e6efdf] text-[#146c43] border border-[#c8dac3] font-semibold"
                  : "text-[#62705e] hover:text-[#14251d] hover:bg-[#eef3e9] border border-transparent"
              }`}
            >
              <Mic className="w-4 h-4" />
              Voice & Personality
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "tasks"}
              onClick={() => setActiveTab("tasks")}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors duration-150 shrink-0 cursor-pointer ${
                activeTab === "tasks"
                  ? "bg-[#e6efdf] text-[#146c43] border border-[#c8dac3] font-semibold"
                  : "text-[#62705e] hover:text-[#14251d] hover:bg-[#eef3e9] border border-transparent"
              }`}
            >
              <Clock className="w-4 h-4" />
              Reminders ({tasks.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "memory"}
              onClick={() => setActiveTab("memory")}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors duration-150 shrink-0 cursor-pointer ${
                activeTab === "memory"
                  ? "bg-[#e6efdf] text-[#146c43] border border-[#c8dac3] font-semibold"
                  : "text-[#62705e] hover:text-[#14251d] hover:bg-[#eef3e9] border border-transparent"
              }`}
            >
              <Brain className="w-4 h-4" />
              Saved facts ({memories.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "logs"}
              onClick={() => setActiveTab("logs")}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors duration-150 shrink-0 cursor-pointer ${
                activeTab === "logs"
                  ? "bg-[#e6efdf] text-[#146c43] border border-[#c8dac3] font-semibold"
                  : "text-[#62705e] hover:text-[#14251d] hover:bg-[#eef3e9] border border-transparent"
              }`}
            >
              <Activity className="w-4 h-4" />
              Activity & Audit Logs ({logs.length})
            </button>
          </div>

          {/* TAB 1: Voice & Personality */}
          {activeTab === "voice" && settings && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left Column: Automation, Voice, Groups, Safeguards */}
              <div className="lg:col-span-5 space-y-6">
                {/* Automation & Reply Rules */}
                <section className="p-6 rounded-xl bg-white border border-[#dde4da] space-y-4">
                  <h2 className="text-base font-semibold text-[#14251d] flex items-center gap-2">
                    <Bot className="w-4 h-4 text-[#146c43]" />
                    Automation & Reply Rules
                  </h2>

                  <div className="divide-y divide-[#edf0e9]">
                    <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
                      <div>
                        <div className="text-sm font-medium text-[#14251d]">AI Agent Active</div>
                        <div className="text-xs text-[#62705e]">
                          Master switch for automated WhatsApp responses on this number.
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        aria-label="Enable AI responses"
                        checked={settings.aiEnabled}
                        onChange={(e) => setSettings({ ...settings, aiEnabled: e.target.checked })}
                        className="w-5 h-5 accent-[#146c43] cursor-pointer shrink-0"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
                      <div>
                        <div className="text-sm font-medium text-[#14251d]">Reply to direct messages</div>
                        <div className="text-xs text-[#62705e]">
                          Respond to incoming 1-on-1 messages and campaign replies.
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.directRepliesEnabled || false}
                        onChange={(e) => setSettings({ ...settings, directRepliesEnabled: e.target.checked })}
                        className="w-5 h-5 accent-[#146c43] cursor-pointer shrink-0"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
                      <div>
                        <div className="text-sm font-medium text-[#14251d]">Transcribe incoming voice notes</div>
                        <div className="text-xs text-[#62705e]">
                          Convert customer audio memos to text before generating a reply.
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.autoTranscribeIncomingVoice}
                        onChange={(e) => setSettings({ ...settings, autoTranscribeIncomingVoice: e.target.checked })}
                        className="w-5 h-5 accent-[#146c43] cursor-pointer shrink-0"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
                      <div>
                        <div className="text-sm font-medium text-[#14251d]">Native 2-Way Voice Notes</div>
                        <div className="text-xs text-[#62705e]">
                          Allow the agent to reply with spoken WhatsApp voice notes.
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        aria-label="Enable voice replies"
                        checked={settings.voiceEnabled}
                        onChange={(e) => setSettings({ ...settings, voiceEnabled: e.target.checked })}
                        className="w-5 h-5 accent-[#146c43] cursor-pointer shrink-0"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-4 pt-3 cursor-pointer">
                      <div>
                        <div className="text-sm font-medium text-[#14251d]">Dual Reply Mode</div>
                        <div className="text-xs text-[#62705e]">
                          Send both a voice note and its text version together.
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        aria-label="Send text with voice replies"
                        checked={settings.dualReplyTextAndVoice}
                        onChange={(e) => setSettings({ ...settings, dualReplyTextAndVoice: e.target.checked })}
                        className="w-5 h-5 accent-[#146c43] cursor-pointer shrink-0"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[#edf0e9]">
                    <div>
                      <label htmlFor="agent-reply-format" className="block text-xs font-semibold text-[#14251d] mb-1.5">
                        Reply format
                      </label>
                      <select
                        id="agent-reply-format"
                        aria-label="Reply format"
                        className="w-full bg-[#fafbf7] border border-[#dde4da] rounded-lg px-3 py-2 text-sm text-[#14251d] focus:outline-none focus:border-[#146c43] focus:ring-2 focus:ring-[#146c43]/20"
                        value={settings.voiceMode || "adaptive"}
                        onChange={(e) => setSettings({ ...settings, voiceMode: e.target.value as AgentSettings["voiceMode"] })}
                      >
                        <option value="adaptive">Adaptive (auto)</option>
                        <option value="text">Text only</option>
                        <option value="voice">Voice when available</option>
                      </select>
                    </div>

                    <div>
                      <label htmlFor="agent-daily-limit" className="block text-xs font-semibold text-[#14251d] mb-1.5">
                        Daily AI reply limit
                      </label>
                      <input
                        id="agent-daily-limit"
                        aria-label="Daily AI processing limit"
                        type="number"
                        min={1}
                        max={10000}
                        className="w-full bg-[#fafbf7] border border-[#dde4da] rounded-lg px-3 py-2 text-sm text-[#14251d] focus:outline-none focus:border-[#146c43] focus:ring-2 focus:ring-[#146c43]/20"
                        value={settings.dailyReplyLimit || 200}
                        onChange={(e) => setSettings({ ...settings, dailyReplyLimit: Number(e.target.value) })}
                      />
                    </div>
                  </div>
                </section>

                {/* Voice Personality (TTS) */}
                <section className="p-6 rounded-xl bg-white border border-[#dde4da] space-y-4">
                  <h2 className="text-base font-semibold text-[#14251d] flex items-center gap-2">
                    <Volume2 className="w-4 h-4 text-[#146c43]" />
                    Voice Personality (TTS)
                  </h2>
                  <div className="grid grid-cols-2 gap-2.5">
                    {VOICES.map((v) => {
                      const selected = settings.voiceId === v.id;
                      return (
                        <button
                          type="button"
                          key={v.id}
                          onClick={() => setSettings({ ...settings, voiceId: v.id })}
                          className={`p-3 rounded-lg border text-left transition-all duration-150 cursor-pointer active:scale-[0.98] ${
                            selected
                              ? "bg-[#f3faf5] border-[#146c43] text-[#14251d] ring-1 ring-[#146c43]/20"
                              : "bg-[#fafbf7] border-[#dde4da] text-[#58645a] hover:bg-[#eef3e9] hover:text-[#14251d]"
                          }`}
                        >
                          <div className={`font-semibold text-sm ${selected ? "text-[#146c43]" : "text-[#14251d]"}`}>
                            {v.name}
                          </div>
                          <div className="text-xs text-[#62705e] line-clamp-1 mt-0.5">{v.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* Groups */}
                <section className="p-6 rounded-xl bg-white border border-[#dde4da] space-y-3">
                  <h2 className="text-base font-semibold text-[#14251d]">Allowed WhatsApp Groups</h2>
                  <p className="text-xs text-[#62705e] leading-relaxed">
                    Disabled by default. Selected groups respond only to an explicit @mention, a reply to the connected account, or the assistant name.
                  </p>
                  {(settings.allowedGroupJids || []).length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {(settings.allowedGroupJids || []).map((jid) => (
                        <button
                          type="button"
                          key={jid}
                          onClick={() =>
                            setSettings({
                              ...settings,
                              allowedGroupJids: settings.allowedGroupJids.filter((id) => id !== jid),
                            })
                          }
                          className="inline-flex items-center gap-1.5 text-xs bg-[#eef3e9] text-[#146c43] border border-[#c8dac3] rounded-md px-2.5 py-1 hover:bg-[#e1ecd8] cursor-pointer"
                        >
                          <span>{jid}</span>
                          <X className="w-3 h-3" />
                        </button>
                      ))}
                    </div>
                  )}
                  <details className="pt-1">
                    <summary className="text-sm font-medium text-[#146c43] cursor-pointer select-none">
                      Choose groups
                    </summary>
                    <div className="mt-3">
                      {selectedInstanceId && (
                        <GroupDirectory
                          key={selectedInstanceId}
                          instanceId={selectedInstanceId}
                          onSelect={(group) =>
                            setSettings({
                              ...settings,
                              allowedGroupJids: (settings.allowedGroupJids || []).includes(group.id)
                                ? settings.allowedGroupJids
                                : [...(settings.allowedGroupJids || []), group.id],
                            })
                          }
                        />
                      )}
                    </div>
                  </details>
                </section>

                {/* Safeguards */}
                <div className="space-y-3">
                  <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-3">
                    <ShieldCheck className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                    <p className="text-xs text-amber-950 leading-relaxed">
                      <strong>Available actions:</strong> The assistant can read business knowledge, manage reminders, and remember explicit preferences in direct chats. External integrations, payments, and campaign launches are unavailable.
                    </p>
                  </div>

                  <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-3">
                    <UserCheck className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" />
                    <p className="text-xs text-rose-950 leading-relaxed">
                      <strong>Human takeover:</strong> Replying manually from the Inbox or a customer asking to speak with a human automatically pauses AI replies for 24 hours for that conversation.
                    </p>
                  </div>
                </div>
              </div>

              {/* Right Column: Prompt, Knowledge, Save & Live Preview */}
              <div className="lg:col-span-7 space-y-6">
                <section className="p-6 rounded-xl bg-white border border-[#dde4da] space-y-5">
                  <div>
                    <h2 className="text-base font-semibold text-[#14251d] flex items-center gap-2">
                      <Brain className="w-4 h-4 text-[#146c43]" />
                      Agent Instructions & Business Knowledge
                    </h2>
                    <p className="text-xs text-[#62705e] mt-1">
                      Define how the assistant speaks and provide approved facts it can use when answering leads and campaign replies.
                    </p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="agent-system-prompt" className="text-sm font-medium text-[#14251d]">
                        System prompt
                      </label>
                      <span className="text-xs text-[#62705e]">{settings.systemPrompt.length} / 4000</span>
                    </div>
                    <textarea
                      id="agent-system-prompt"
                      value={settings.systemPrompt}
                      onChange={(e) => setSettings({ ...settings, systemPrompt: e.target.value })}
                      maxLength={4000}
                      rows={7}
                      className="w-full bg-[#fafbf7] border border-[#dde4da] rounded-lg p-3.5 text-sm text-[#14251d] placeholder:text-[#7b897e] focus:outline-none focus:border-[#146c43] focus:ring-2 focus:ring-[#146c43]/20 leading-relaxed resize-y"
                      placeholder="Describe the assistant's role, tone, and reply rules..."
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="agent-business-info" className="text-sm font-medium text-[#14251d]">
                        Business information
                      </label>
                      <span className="text-xs text-[#62705e]">{(settings.knowledgeText || "").length} / 20000</span>
                    </div>
                    <textarea
                      id="agent-business-info"
                      aria-label="Business information"
                      rows={8}
                      maxLength={20000}
                      className="w-full bg-[#fafbf7] border border-[#dde4da] rounded-lg p-3.5 text-sm text-[#14251d] placeholder:text-[#7b897e] focus:outline-none focus:border-[#146c43] focus:ring-2 focus:ring-[#146c43]/20 leading-relaxed resize-y"
                      value={settings.knowledgeText || ""}
                      onChange={(e) => setSettings({ ...settings, knowledgeText: e.target.value })}
                      placeholder="Approved products, pricing, campaign offer details, opening hours, FAQs, and escalation instructions..."
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#edf0e9]">
                    <span className="text-xs text-[#62705e]">
                      Settings apply to this WhatsApp number immediately after saving.
                    </span>
                    <button
                      type="button"
                      onClick={handleSaveSettings}
                      disabled={saving}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#146c43] hover:bg-[#0a5130] text-white font-semibold text-sm transition-all duration-150 ease-out active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                    >
                      {saving ? (
                        <RefreshCw className="w-4 h-4 animate-spin" />
                      ) : saveSuccess ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <Save className="w-4 h-4" />
                      )}
                      {saveSuccess ? "Saved!" : saving ? "Saving…" : "Save Changes"}
                    </button>
                  </div>
                </section>

                {/* Preview / Test Your Assistant */}
                <section className="p-6 rounded-xl bg-white border border-[#dde4da] space-y-3">
                  <div className="flex items-center gap-2">
                    <MessageSquare className="w-4 h-4 text-[#146c43]" />
                    <h2 className="text-base font-semibold text-[#14251d]">Test your assistant</h2>
                  </div>
                  <p className="text-xs text-[#62705e]">
                    Uses your saved instructions and business information. This preview does not send WhatsApp messages or change reminders and saved facts.
                  </p>
                  <textarea
                    aria-label="Test message"
                    rows={3}
                    maxLength={2000}
                    className="w-full bg-[#fafbf7] border border-[#dde4da] rounded-lg p-3.5 text-sm text-[#14251d] placeholder:text-[#7b897e] focus:outline-none focus:border-[#146c43] focus:ring-2 focus:ring-[#146c43]/20"
                    value={previewText}
                    onChange={(event) => setPreviewText(event.target.value)}
                    placeholder="Ask a question to test your assistant (e.g. What are your prices?)"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="text-xs text-[#14251d] flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        className="w-4 h-4 accent-[#146c43]"
                        checked={previewVoice}
                        disabled={!capabilities.voiceConfigured}
                        onChange={(event) => setPreviewVoice(event.target.checked)}
                      />
                      Generate voice preview
                    </label>
                    <button
                      type="button"
                      className="px-4 py-2 rounded-lg bg-[#146c43] hover:bg-[#0a5130] text-white text-xs font-semibold transition-all duration-150 ease-out active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                      disabled={previewBusy || !previewText.trim() || !capabilities.textConfigured}
                      onClick={() => void runPreview()}
                    >
                      {previewBusy ? "Testing…" : "Run test"}
                    </button>
                  </div>
                  {previewResult && (
                    <div className="mt-2 p-4 rounded-lg bg-[#f3faf5] border border-[#c8dac3] space-y-2.5 text-sm text-[#14251d] whitespace-pre-wrap" aria-live="polite">
                      <p>{previewResult.text}</p>
                      {previewResult.audio && <audio aria-label="AI voice preview" controls src={previewResult.audio} className="w-full" />}
                    </div>
                  )}
                </section>
              </div>
            </div>
          )}

          {/* TAB 2: Reminders */}
          {activeTab === "tasks" && (
            <section className="p-6 rounded-xl bg-white border border-[#dde4da] space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-[#14251d]">Scheduled Proactive Tasks</h2>
                  <p className="text-xs text-[#62705e] mt-0.5">
                    Reminders created via direct chats or voice notes that the agent pushes to WhatsApp when due.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Refresh reminders"
                  onClick={() => void loadData(selectedInstanceId)}
                  className="p-2 rounded-lg bg-[#fafbf7] border border-[#dde4da] hover:bg-[#eef3e9] text-[#58645a] hover:text-[#14251d] cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
              </div>

              {tasks.length === 0 ? (
                <div className="text-center py-12 text-[#62705e] text-sm border border-dashed border-[#dde4da] rounded-lg">
                  No scheduled reminders found. Try messaging your connected number: <em>&quot;Remind me in 30 minutes to review the order&quot;</em>.
                </div>
              ) : (
                <div className="divide-y divide-[#edf0e9]">
                  {tasks.map((t) => (
                    <div key={t.id} className="py-3.5 flex flex-wrap items-center justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-[#14251d]">{t.prompt}</div>
                        <div className="text-xs text-[#62705e] mt-0.5">
                          Recipient: +{t.remoteJid.replace(/@.*$/, "")} · Scheduled for: {new Date(t.triggerAt).toLocaleString()}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`px-2.5 py-0.5 text-xs font-semibold rounded-full border capitalize ${
                            t.status === "completed"
                              ? "bg-[#e6efdf] text-[#146c43] border-[#c8dac3]"
                              : t.status === "pending"
                              ? "bg-amber-50 text-amber-900 border-amber-200"
                              : "bg-rose-50 text-rose-800 border-rose-200"
                          }`}
                        >
                          {t.status}
                        </span>
                        {t.status === "pending" && (
                          <button
                            type="button"
                            className="text-xs border border-[#dde4da] bg-[#fafbf7] hover:bg-[#eef3e9] text-[#14251d] rounded-md px-2.5 py-1 cursor-pointer"
                            onClick={() => void manage("cancel_reminder", t.id)}
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* TAB 3: Saved facts */}
          {activeTab === "memory" && (
            <section className="p-6 rounded-xl bg-white border border-[#dde4da] space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-[#14251d]">Saved Contact Memories</h2>
                  <p className="text-xs text-[#62705e] mt-0.5">
                    Preferences and facts saved at a customer&apos;s explicit request in direct chats.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Refresh saved facts"
                  onClick={() => void loadData(selectedInstanceId)}
                  className="p-2 rounded-lg bg-[#fafbf7] border border-[#dde4da] hover:bg-[#eef3e9] text-[#58645a] hover:text-[#14251d] cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
              </div>

              {memories.length === 0 ? (
                <div className="text-center py-12 text-[#62705e] text-sm border border-dashed border-[#dde4da] rounded-lg">
                  No contact memories stored yet. When someone asks the assistant to remember a preference, it appears here.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {memories.map((m) => (
                    <div key={m.id} className="p-4 rounded-lg bg-[#fafbf7] border border-[#dde4da] space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold uppercase tracking-wider text-[#146c43]">
                          {m.category}
                        </span>
                        <span className="text-xs text-[#62705e]">+{m.remoteJid.replace(/@.*$/, "")}</span>
                      </div>
                      <div className="text-sm font-semibold text-[#14251d] capitalize">
                        {m.key.replace(/_/g, " ")}
                      </div>
                      <div className="text-xs text-[#14251d] bg-white border border-[#edf0e9] p-2.5 rounded-md">
                        {m.value}
                      </div>
                      <button
                        type="button"
                        className="text-xs border border-[#dde4da] bg-white hover:bg-[#eef3e9] text-[#58645a] hover:text-[#14251d] rounded-md px-2.5 py-1 cursor-pointer"
                        onClick={() => void manage("forget_memory", m.id)}
                      >
                        Forget
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* TAB 4: Activity & Audit Logs */}
          {activeTab === "logs" && (
            <section className="p-6 rounded-xl bg-white border border-[#dde4da] space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-[#14251d]">Real-Time Activity & Audit Logs</h2>
                  <p className="text-xs text-[#62705e] mt-0.5">
                    Transcriptions, model calls, tool executions, voice synthesis, and handover events.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Refresh activity logs"
                  onClick={() => void loadData(selectedInstanceId)}
                  className="p-2 rounded-lg bg-[#fafbf7] border border-[#dde4da] hover:bg-[#eef3e9] text-[#58645a] hover:text-[#14251d] cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
              </div>

              {logs.length === 0 ? (
                <div className="text-center py-12 text-[#62705e] text-sm border border-dashed border-[#dde4da] rounded-lg">
                  No activity logged yet. Events appear here when incoming WhatsApp messages or previews are processed.
                </div>
              ) : (
                <div className="divide-y divide-[#edf0e9]">
                  {logs.map((log) => (
                    <div key={log.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {getEventBadge(log.eventType)}
                          <span className="text-sm font-medium text-[#14251d]">{log.summary}</span>
                        </div>
                        <div className="text-xs text-[#62705e]">
                          Target: +{log.remoteJid.replace(/@.*$/, "")} · {new Date(log.createdAt).toLocaleString()}
                        </div>
                      </div>
                      {log.details && Object.keys(log.details).length > 0 && (
                        <div className="text-xs font-mono text-[#58645a] bg-[#fafbf7] border border-[#dde4da] rounded-md px-2.5 py-1 max-w-sm truncate">
                          {JSON.stringify(log.details)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
