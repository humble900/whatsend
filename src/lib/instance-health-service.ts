import { db } from "@/db";
import {
  campaigns,
  campaignAccounts,
  outboundMessages,
  whatsappInstances,
} from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";
import type { InstanceHealthStatus } from "./instance-health";

export interface InstanceHealthUpdate {
  status: InstanceHealthStatus;
  reason?: string | null;
  restrictedUntil?: Date | null;
  phoneNumber?: string | null;
}

/**
 * Persist an instance's WhatsApp health state and pause any running campaigns
 * if all of their sending accounts are now unavailable due to a ban/restriction.
 */
export async function recordInstanceHealth(
  instanceId: string,
  tenantId: string,
  update: InstanceHealthUpdate,
  database: typeof db = db,
) {
  const now = new Date();
  await database
    .update(whatsappInstances)
    .set({
      status: update.status,
      statusReason: update.status === "connected" ? null : (update.reason ?? null),
      statusUpdatedAt: now,
      restrictedUntil: update.status === "restricted" ? (update.restrictedUntil ?? null) : null,
      ...(update.status === "connected"
        ? { connectedAt: sql`coalesce(${whatsappInstances.connectedAt}, now())` }
        : {}),
      ...(update.phoneNumber ? { phoneNumber: update.phoneNumber } : {}),
    })
    .where(and(eq(whatsappInstances.id, instanceId), eq(whatsappInstances.tenantId, tenantId)));

  if (update.status === "banned" || update.status === "restricted") {
    await pauseExhaustedRunningCampaigns(instanceId, tenantId, database);
  }
}

/**
 * Soft-archive a WhatsApp instance when deleted by a user so its contacts,
 * inbox history, and campaign analytics remain intact while freeing its proxy
 * and pausing any running campaigns that have no other connected senders.
 */
export async function archiveInstance(
  instanceId: string,
  tenantId: string,
  reason: string | null,
  database: typeof db = db,
) {
  const now = new Date();
  await database
    .update(whatsappInstances)
    .set({
      status: "archived",
      archivedAt: now,
      archivedReason: reason,
      statusReason: reason,
      statusUpdatedAt: now,
      restrictedUntil: null,
      proxyId: null,
    })
    .where(and(eq(whatsappInstances.id, instanceId), eq(whatsappInstances.tenantId, tenantId)));

  await pauseExhaustedRunningCampaigns(instanceId, tenantId, database);
}

async function pauseExhaustedRunningCampaigns(
  instanceId: string,
  tenantId: string,
  database: typeof db = db,
) {
  const runningCampaigns = await database.execute(sql`
    select distinct c.id
    from campaigns c
    where c.tenant_id = ${tenantId}
      and c.status = 'running'
      and (
        exists (
          select 1 from campaign_accounts ca
          where ca.campaign_id = c.id and ca.instance_id = ${instanceId}
        )
        or exists (
          select 1 from outbound_messages om
          where om.campaign_id = c.id and om.tenant_id = ${tenantId}
            and om.instance_id = ${instanceId} and om.status = 'queued'
        )
      )
  `);

  const ids = runningCampaigns.map((row) => String(row.id));
  if (!ids.length) return;

  for (const campaignId of ids) {
    const linked = await database
      .select({ status: whatsappInstances.status })
      .from(campaignAccounts)
      .innerJoin(whatsappInstances, eq(campaignAccounts.instanceId, whatsappInstances.id))
      .where(and(eq(campaignAccounts.campaignId, campaignId), eq(whatsappInstances.tenantId, tenantId)));

    const queuedAccounts = !linked.length
      ? await database
          .selectDistinct({ status: whatsappInstances.status })
          .from(outboundMessages)
          .innerJoin(whatsappInstances, eq(outboundMessages.instanceId, whatsappInstances.id))
          .where(
            and(
              eq(outboundMessages.campaignId, campaignId),
              eq(outboundMessages.tenantId, tenantId),
              eq(outboundMessages.status, "queued"),
            ),
          )
      : linked;

    const hasHealthyAccount = queuedAccounts.some((a) => a.status === "connected");
    if (!hasHealthyAccount) {
      await database
        .update(campaigns)
        .set({ status: "paused" })
        .where(
          and(
            eq(campaigns.id, campaignId),
            eq(campaigns.tenantId, tenantId),
            eq(campaigns.status, "running"),
          ),
        );
    }
  }
}
