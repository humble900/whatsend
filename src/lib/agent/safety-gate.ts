/**
 * Two-Tier Safety Gatekeeper (The Instinct Killer Feature)
 * 
 * Prevents unauthorized or rogue agent executions (e.g. sending bulk blasts,
 * deleting appointments, financial operations) by enforcing human confirmation.
 */

import { db } from "@/db";
import { pendingActions } from "@/db/schema";
import { and, eq,gt } from "drizzle-orm";
import type { OutboundPayload } from "@/lib/messaging-contracts";

export enum ActionTier {
  TIER_1_SAFE = "read_or_reversible",
  TIER_2_DANGEROUS = "mutation_or_financial",
}

export interface PendingActionInput {
  tenantId: string;
  instanceId: string;
  remoteJid: string;
  actionType: string;
  summaryText: string;
  payload: Record<string, unknown>;
  expiresInMinutes?: number;
}

export async function createPendingActionGate(
  input: PendingActionInput
): Promise<{ pendingId: string; interactiveCard: OutboundPayload }> {
  const expiresAt = new Date(Date.now() + (input.expiresInMinutes || 30) * 60 * 1000);

  const [inserted] = await db
    .insert(pendingActions)
    .values({
      tenantId: input.tenantId,
      instanceId: input.instanceId,
      remoteJid: input.remoteJid,
      actionType: input.actionType,
      summaryText: input.summaryText,
      payload: input.payload,
      status: "waiting_approval",
      expiresAt,
    })
    .returning();

  // Create interactive WhatsApp button message
  const interactiveCard: OutboundPayload = {
    type: "buttons",
    title: "⚠️ Action Approval Required",
    description: `${input.summaryText}\n\nDo you want me to proceed with this action?`,
    footer: "Whatsend Autonomous Agent Safety Gate",
    buttons: [
      {
        type: "reply",
        id: `approve_${inserted.id}`,
        displayText: "✅ Approve & Execute",
      },
      {
        type: "reply",
        id: `reject_${inserted.id}`,
        displayText: "❌ Cancel / Reject",
      },
    ],
  };

  return { pendingId: inserted.id, interactiveCard };
}

export async function resolvePendingAction(
  tenantId: string,
  pendingId: string,
  decision: "approve" | "reject",
  scope:{instanceId:string;remoteJid:string}
): Promise<{ status: "approved" | "rejected" | "expired" | "not_found"; action?: typeof pendingActions.$inferSelect }> {
  if(scope.remoteJid.endsWith('@g.us'))return {status:'not_found'};
  const row = await db.query.pendingActions.findFirst({
    where: and(
      eq(pendingActions.id, pendingId),
      eq(pendingActions.tenantId, tenantId),eq(pendingActions.instanceId,scope.instanceId),eq(pendingActions.remoteJid,scope.remoteJid)
    ),
  });

  if (!row) return { status: "not_found" };
  if (row.status !== "waiting_approval") return { status: row.status as "approved" | "rejected" | "expired", action: row };
  if (row.expiresAt < new Date()) {
    await db.update(pendingActions).set({ status: "expired" }).where(eq(pendingActions.id, row.id));
    return { status: "expired", action: row };
  }

  const newStatus = decision === "approve" ? "approved" : "rejected";
  const [updated] = await db
    .update(pendingActions)
    .set({ status: newStatus, updatedAt: new Date() })
    .where(and(eq(pendingActions.id,row.id),eq(pendingActions.tenantId,tenantId),eq(pendingActions.instanceId,scope.instanceId),eq(pendingActions.remoteJid,scope.remoteJid),eq(pendingActions.status,'waiting_approval'),gt(pendingActions.expiresAt,new Date())))
    .returning();

  return updated?{status:newStatus,action:updated}:{status:'not_found'};
}
