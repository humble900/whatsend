import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { db } from "../src/db/index.ts";
import {
  tenants,
  users,
  proxies,
  whatsappInstances,
  contacts,
  messages,
  campaigns,
  campaignAccounts,
  campaignLeads,
  outboundMessages,
} from "../src/db/schema.ts";
import { archiveInstance } from "../src/lib/instance-health-service.ts";
import {
  campaignAnalytics,
  campaignFailoverSummary,
  rebalanceStartedCampaignAccounts,
  reassignCampaignSenders,
} from "../src/lib/campaign-service.ts";

class RollbackSentinel extends Error {
  constructor() {
    super("INTENTIONAL_TEST_ROLLBACK");
  }
}

async function run() {
  try {
    await db.transaction(async (tx) => {
      const [tenant] = await tx
        .insert(tenants)
        .values({ name: `FailoverTest-${randomUUID().slice(0, 8)}` })
        .returning({ id: tenants.id });

      const userId = randomUUID();
      await tx.insert(users).values({
        id: userId,
        tenantId: tenant.id,
        email: `failover-${randomUUID().slice(0, 8)}@example.com`,
      });

      const [proxy] = await tx
        .insert(proxies)
        .values({
          tenantId: tenant.id,
          ipAddress: "198.51.100.10",
          port: 8080,
          isActive: true,
        })
        .returning({ id: proxies.id });

      const [bannedInst, newInst, extraInst] = await tx
        .insert(whatsappInstances)
        .values([
          {
            tenantId: tenant.id,
            proxyId: proxy.id,
            name: "BannedLine",
            evolutionInstanceId: `evo-ban-${randomUUID().slice(0, 8)}`,
            evolutionServerUrl: "http://127.0.0.1:8080",
            phoneNumber: "14155550111",
            status: "banned",
            statusReason: "WhatsApp banned or blocked this number (403).",
          },
          {
            tenantId: tenant.id,
            name: "FreshLine",
            evolutionInstanceId: `evo-new-${randomUUID().slice(0, 8)}`,
            evolutionServerUrl: "http://127.0.0.1:8080",
            phoneNumber: "14155550222",
            status: "connected",
            connectedAt: new Date(),
          },
          {
            tenantId: tenant.id,
            name: "ExtraLine",
            evolutionInstanceId: `evo-extra-${randomUUID().slice(0, 8)}`,
            evolutionServerUrl: "http://127.0.0.1:8080",
            phoneNumber: "14155550333",
            status: "connected",
            connectedAt: new Date(),
          },
        ])
        .returning();

      const now = new Date();
      const [campaign] = await tx
        .insert(campaigns)
        .values({
          tenantId: tenant.id,
          name: "Failover Campaign",
          status: "running",
          spintaxTemplate: "Hello {{name}}",
          variants: [{ id: "A", label: "Variant A", weight: 100, enabled: true, spintaxTemplate: "Hello {{name}}", payload: { type: "text", text: "Hello {{name}}" } }],
          totalContacts: 4,
          contactsProcessed: 1,
          consentConfirmedAt: now,
          startedAt: now,
        })
        .returning();

      await tx.insert(campaignAccounts).values({
        campaignId: campaign.id,
        instanceId: bannedInst.id,
      });

      await tx.insert(contacts).values({
        tenantId: tenant.id,
        instanceId: bannedInst.id,
        remoteJid: "15550001001@s.whatsapp.net",
        pushName: "Alice",
      });

      await tx.insert(messages).values({
        tenantId: tenant.id,
        instanceId: bannedInst.id,
        remoteJid: "15550001001@s.whatsapp.net",
        isFromMe: true,
        messageText: "Hello Alice",
        status: "delivered",
      });

      await tx.insert(campaignLeads).values([
        { tenantId: tenant.id, campaignId: campaign.id, phone: "15550001001", name: "Alice", variables: { name: "Alice" } },
        { tenantId: tenant.id, campaignId: campaign.id, phone: "15550001002", name: "Bob", variables: { name: "Bob" } },
        { tenantId: tenant.id, campaignId: campaign.id, phone: "15550001003", name: "Carol", variables: { name: "Carol" } },
        // Orphaned lead (simulating an outbox row deleted prior to soft-archive)
        { tenantId: tenant.id, campaignId: campaign.id, phone: "15550001004", name: "Dave", variables: { name: "Dave" } },
      ]);

      await tx.insert(outboundMessages).values([
        {
          tenantId: tenant.id,
          instanceId: bannedInst.id,
          campaignId: campaign.id,
          campaignSequence: 0,
          requestKey: `campaign-${campaign.id}-15550001001`,
          requestHash: "h1",
          remoteJid: "15550001001@s.whatsapp.net",
          payload: { type: "text", text: "Hello Alice" },
          messageText: "Hello Alice",
          status: "delivered",
          sentAt: now,
        },
        {
          tenantId: tenant.id,
          instanceId: bannedInst.id,
          campaignId: campaign.id,
          campaignSequence: 1,
          requestKey: `campaign-${campaign.id}-15550001002`,
          requestHash: "h2",
          remoteJid: "15550001002@s.whatsapp.net",
          payload: { type: "text", text: "Hello Bob" },
          messageText: "Hello Bob",
          status: "queued",
        },
        {
          tenantId: tenant.id,
          instanceId: bannedInst.id,
          campaignId: campaign.id,
          campaignSequence: 2,
          requestKey: `campaign-${campaign.id}-15550001003`,
          requestHash: "h3",
          remoteJid: "15550001003@s.whatsapp.net",
          payload: { type: "text", text: "Hello Carol" },
          messageText: "Hello Carol",
          status: "failed",
          lastError: "WhatsApp provider (403): Account banned",
        },
      ]);

      // 1. Archiving bannedInst preserves all contacts, messages, outbox, frees proxy, and pauses campaign
      await archiveInstance(
        bannedInst.id,
        tenant.id,
        "WhatsApp banned or blocked this number (403).",
        tx,
      );

      const [archived] = await tx.select().from(whatsappInstances).where(eq(whatsappInstances.id, bannedInst.id));
      assert.equal(archived.status, "archived");
      assert.ok(archived.archivedAt instanceof Date);
      assert.equal(archived.proxyId, null);

      const [campAfterArchive] = await tx.select().from(campaigns).where(eq(campaigns.id, campaign.id));
      assert.equal(campAfterArchive.status, "paused");

      const analyticsBefore = await campaignAnalytics(campaign.id, tenant.id, tx, false);
      assert.equal(analyticsBefore.sent, 1);
      assert.equal(analyticsBefore.delivered, 1);
      assert.equal(analyticsBefore.queued, 1);
      assert.equal(analyticsBefore.failed, 1);

      const summary = await campaignFailoverSummary(campaign.id, tenant.id, "paused", tx);
      assert.deepEqual(summary, {
        unavailableQueuedCount: 1,
        unavailableFailedCount: 1,
        missingOutboxCount: 1,
      });

      // 2. Reassign queued + failed + missing leads onto newInst and resume
      const result = await reassignCampaignSenders(tx, campaign.id, tenant.id, userId, {
        targetInstanceIds: [newInst.id],
        includeFailed: true,
        includeMissingLeads: true,
        resumeAfterReassign: true,
      });
      assert.equal(result.reassignedCount, 2);
      assert.equal(result.recoveredMissingCount, 1);
      assert.equal(result.totalQueued, 3);
      assert.equal(result.status, "running");

      const outboxRows = await tx
        .select()
        .from(outboundMessages)
        .where(eq(outboundMessages.campaignId, campaign.id))
        .orderBy(asc(outboundMessages.campaignSequence));

      assert.equal(outboxRows.length, 4);
      // Alice remains untouched on bannedInst with status 'delivered'
      assert.equal(outboxRows[0].remoteJid, "15550001001@s.whatsapp.net");
      assert.equal(outboxRows[0].instanceId, bannedInst.id);
      assert.equal(outboxRows[0].status, "delivered");

      // Bob, Carol, Dave are queued on newInst
      assert.deepEqual(
        outboxRows.slice(1).map((r) => [r.remoteJid, r.instanceId, r.status]),
        [
          ["15550001002@s.whatsapp.net", newInst.id, "queued"],
          ["15550001003@s.whatsapp.net", newInst.id, "queued"],
          ["15550001004@s.whatsapp.net", newInst.id, "queued"],
        ],
      );

      // 2b. Adding extraInst in Options rebalances the 3 queued rows across both healthy lines without touching Alice
      const rebalanced = await rebalanceStartedCampaignAccounts(tx, campaign.id, tenant.id, [
        newInst.id,
        extraInst.id,
      ]);
      assert.equal(rebalanced.rebalancedCount, 3);

      const outboxAfterRebalance = await tx
        .select()
        .from(outboundMessages)
        .where(eq(outboundMessages.campaignId, campaign.id))
        .orderBy(asc(outboundMessages.campaignSequence));

      assert.equal(outboxAfterRebalance[0].status, "delivered");
      assert.equal(outboxAfterRebalance[0].instanceId, bannedInst.id);
      const assignedIds = new Set(outboxAfterRebalance.slice(1).map((r) => r.instanceId));
      assert.equal(assignedIds.has(newInst.id), true);
      assert.equal(assignedIds.has(extraInst.id), true);

      // 3. Direct hard DELETE on bannedInst with historical outbox rows is rejected by FK RESTRICT
      await assert.rejects(
        () => tx.delete(whatsappInstances).where(eq(whatsappInstances.id, bannedInst.id)),
      );

      throw new RollbackSentinel();
    });
  } catch (err) {
    if (err instanceof RollbackSentinel) {
      console.log("campaign-failover.integration.mjs: all assertions passed (rolled back cleanly)");
      return;
    }
    throw err;
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
