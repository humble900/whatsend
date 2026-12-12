/**
 * Agent Activity & Audit Logger
 * 
 * Persists live agent operations, tool calls, STT transcripts, and safety events
 * to PostgreSQL for real-time auditability and monitoring.
 */

import { db } from "@/db";
import { agentActivityLogs } from "@/db/schema";

export type AgentEventType =
  | "voice_transcribed"
  | "model_usage"
  | "tool_call"
  | "reasoning"
  | "voice_synthesized"
  | "action_gate"
  | "human_handover"
  | "task_scheduled"
  | "group_participation";

export async function logAgentActivity(
  tenantId: string,
  instanceId: string,
  remoteJid: string,
  eventType: AgentEventType,
  summary: string,
  details: Record<string, unknown> = {}
): Promise<void> {
  try {
    await db.insert(agentActivityLogs).values({
      tenantId,
      instanceId,
      remoteJid,
      eventType,
      summary: summary.slice(0, 500),
      details,
    });
  } catch (error) {
    console.error("Failed to log agent activity:", error);
  }
}
