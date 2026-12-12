import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, asc } from "drizzle-orm";
import { db } from "../src/db/index.ts";
import {
  tenants,
  users,
  whatsappInstances,
  campaigns,
  campaignAccounts,
  campaignLeads,
  outboundMessages,
} from "../src/db/schema.ts";
import {
  addCampaignLeadsToCampaign,
  removeCampaignLeadsFromCampaign,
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
        .values({ name: `LeadsTest-${randomUUID().slice(0, 8)}` })
        .returning({ id: tenants.id });

      const userId = randomUUID();
      await tx.insert(users).values({
        id: userId,
        tenantId: tenant.id,
        email: `leadstest-${randomUUID().slice(0, 8)}@example.com`,
      });

      const [instance] = await tx
        .insert(whatsappInstances)
        .values({
          tenantId: tenant.id,
          name: "LeadTestDevice",
          evolutionInstanceId: `evo-${randomUUID().slice(0, 8)}`,
          evolutionServerUrl: "http://127.0.0.1:8080",
          phoneNumber: "15559990000",
          status: "connected",
        })
        .returning({ id: whatsappInstances.id });

      const template = "Hello {{name}} in {{city}}";
      const variants = [{ id: "A", label: "Variant A", weight: 100, enabled: true, spintaxTemplate: template, payload: { type: "text", text: template } }];
      const now = new Date();

      // 1. Running campaign with 1 sent lead (seq 0) and 1 queued lead (seq 1)
      const [runningCampaign] = await tx
        .insert(campaigns)
        .values({
          tenantId: tenant.id,
          name: "Running Campaign",
          status: "running",
          spintaxTemplate: template,
          variants,
          totalContacts: 2,
          contactsProcessed: 1,
          consentConfirmedAt: now,
          startedAt: now,
        })
        .returning({ id: campaigns.id });

      await tx.insert(campaignAccounts).values({
        campaignId: runningCampaign.id,
        instanceId: instance.id,
      });

      const [leadSent, leadQueued] = await tx
        .insert(campaignLeads)
        .values([
          {
            tenantId: tenant.id,
            campaignId: runningCampaign.id,
            phone: "15550001001",
            name: "Alice",
            variables: { name: "Alice", city: "NYC" },
          },
          {
            tenantId: tenant.id,
            campaignId: runningCampaign.id,
            phone: "15550001002",
            name: "Bob",
            variables: { name: "Bob", city: "LA" },
          },
        ])
        .returning();

      await tx.insert(outboundMessages).values([
        {
          tenantId: tenant.id,
          instanceId: instance.id,
          campaignId: runningCampaign.id,
          campaignSequence: 0,
          requestKey: `campaign-${runningCampaign.id}-15550001001`,
          requestHash: "hash-1",
          remoteJid: "15550001001@s.whatsapp.net",
          payload: { text: "Hello Alice in NYC" },
          messageText: "Hello Alice in NYC",
          status: "sent",
          sentAt: now,
        },
        {
          tenantId: tenant.id,
          instanceId: instance.id,
          campaignId: runningCampaign.id,
          campaignSequence: 1,
          requestKey: `campaign-${runningCampaign.id}-15550001002`,
          requestHash: "hash-2",
          remoteJid: "15550001002@s.whatsapp.net",
          payload: { text: "Hello Bob in LA" },
          messageText: "Hello Bob in LA",
          status: "queued",
        },
      ]);

      // Test 1a: Missing template variable rejected with 400
      await assert.rejects(
        () =>
          addCampaignLeadsToCampaign(tx, runningCampaign.id, tenant.id, userId, [
            { phone: "15550001003", name: "Carol", variables: {} },
          ]),
        (err) => err?.status === 400,
      );

      // Test 1b: Add 1 duplicate + 2 new leads -> appends at seq 2, 3 and leaves existing rows intact
      const addRes = await addCampaignLeadsToCampaign(
        tx,
        runningCampaign.id,
        tenant.id,
        userId,
        [
          { phone: "15550001001", name: "Alice Dup", variables: { name: "Alice", city: "NYC" } },
          { phone: "15550001004", name: "Dave", variables: { name: "Dave", city: "Austin" } },
          { phone: "15550001005", name: "Eve", variables: { name: "Eve", city: "Miami" } },
        ],
      );
      assert.equal(addRes.addedCount, 2);
      assert.equal(addRes.skippedDuplicates, 1);
      assert.equal(addRes.status, "running");

      const outboxAfterAdd = await tx
        .select()
        .from(outboundMessages)
        .where(eq(outboundMessages.campaignId, runningCampaign.id))
        .orderBy(asc(outboundMessages.campaignSequence));

      assert.equal(outboxAfterAdd.length, 4);
      assert.deepEqual(
        outboxAfterAdd.map((r) => [r.remoteJid, r.campaignSequence, r.status]),
        [
          ["15550001001@s.whatsapp.net", 0, "sent"],
          ["15550001002@s.whatsapp.net", 1, "queued"],
          ["15550001004@s.whatsapp.net", 2, "queued"],
          ["15550001005@s.whatsapp.net", 3, "queued"],
        ],
      );

      const [runningAfterAdd] = await tx
        .select()
        .from(campaigns)
        .where(eq(campaigns.id, runningCampaign.id));
      assert.equal(runningAfterAdd.totalContacts, 4);
      assert.equal(runningAfterAdd.contactsProcessed, 1);

      // Test 4: Removing a sent or sending lead is rejected with 409 and leaves DB intact
      await assert.rejects(
        () => removeCampaignLeadsFromCampaign(tx, runningCampaign.id, tenant.id, [leadSent.id]),
        (err) => err?.status === 409,
      );

      await tx
        .update(outboundMessages)
        .set({ status: "sending" })
        .where(eq(outboundMessages.requestKey, `campaign-${runningCampaign.id}-15550001004`));

      const [leadDave] = await tx
        .select()
        .from(campaignLeads)
        .where(eq(campaignLeads.phone, "15550001004"));
      await assert.rejects(
        () => removeCampaignLeadsFromCampaign(tx, runningCampaign.id, tenant.id, [leadDave.id]),
        (err) => err?.status === 409,
      );

      // Test 3: Removing queued and failed leads deletes both outbox & leads and transitions running -> completed when all remaining are processed
      await tx
        .update(outboundMessages)
        .set({ status: "failed" })
        .where(eq(outboundMessages.requestKey, `campaign-${runningCampaign.id}-15550001004`));
      const [leadEve] = await tx
        .select()
        .from(campaignLeads)
        .where(eq(campaignLeads.phone, "15550001005"));

      const removeRes = await removeCampaignLeadsFromCampaign(
        tx,
        runningCampaign.id,
        tenant.id,
        [leadQueued.id, leadDave.id, leadEve.id],
      );
      assert.equal(removeRes.removedCount, 3);
      assert.equal(removeRes.status, "completed");

      const remainingLeads = await tx
        .select()
        .from(campaignLeads)
        .where(eq(campaignLeads.campaignId, runningCampaign.id));
      const remainingOutbox = await tx
        .select()
        .from(outboundMessages)
        .where(eq(outboundMessages.campaignId, runningCampaign.id));
      const [runningAfterRemove] = await tx
        .select()
        .from(campaigns)
        .where(eq(campaigns.id, runningCampaign.id));

      assert.equal(remainingLeads.length, 1);
      assert.equal(remainingOutbox.length, 1);
      assert.equal(runningAfterRemove.totalContacts, 1);
      assert.equal(runningAfterRemove.contactsProcessed, 1);
      assert.equal(runningAfterRemove.status, "completed");

      // Test 2: Adding leads to a completed campaign transitions it to paused and clears completedAt
      const [completedCampaign] = await tx
        .insert(campaigns)
        .values({
          tenantId: tenant.id,
          name: "Completed Campaign",
          status: "completed",
          spintaxTemplate: template,
          variants,
          totalContacts: 1,
          contactsProcessed: 1,
          consentConfirmedAt: now,
          startedAt: now,
          completedAt: now,
        })
        .returning({ id: campaigns.id });

      await tx.insert(campaignAccounts).values({
        campaignId: completedCampaign.id,
        instanceId: instance.id,
      });

      await tx.insert(campaignLeads).values({
        tenantId: tenant.id,
        campaignId: completedCampaign.id,
        phone: "15550002000",
        name: "Existing",
        variables: { name: "Existing", city: "Chicago" },
      });

      await tx.insert(outboundMessages).values({
        tenantId: tenant.id,
        instanceId: instance.id,
        campaignId: completedCampaign.id,
        campaignSequence: 0,
        requestKey: `campaign-${completedCampaign.id}-15550002000`,
        requestHash: "hash-completed-1",
        remoteJid: "15550002000@s.whatsapp.net",
        payload: { text: "Hello Existing in Chicago" },
        messageText: "Hello Existing in Chicago",
        status: "sent",
        sentAt: now,
      });

      const completedAddRes = await addCampaignLeadsToCampaign(
        tx,
        completedCampaign.id,
        tenant.id,
        userId,
        [{ phone: "15550002001", name: "Frank", variables: { name: "Frank", city: "Boston" } }],
      );
      assert.equal(completedAddRes.addedCount, 1);
      assert.equal(completedAddRes.status, "paused");

      const [completedAfterAdd] = await tx
        .select()
        .from(campaigns)
        .where(eq(campaigns.id, completedCampaign.id));
      assert.equal(completedAfterAdd.status, "paused");
      assert.equal(completedAfterAdd.completedAt, null);
      assert.equal(completedAfterAdd.totalContacts, 2);

      // Test 5: Cancelled campaign rejects both add and remove with 409
      const [cancelledCampaign] = await tx
        .insert(campaigns)
        .values({
          tenantId: tenant.id,
          name: "Cancelled Campaign",
          status: "cancelled",
          spintaxTemplate: template,
          variants,
          totalContacts: 1,
          contactsProcessed: 0,
        })
        .returning({ id: campaigns.id });

      const [cancelledLead] = await tx
        .insert(campaignLeads)
        .values({
          tenantId: tenant.id,
          campaignId: cancelledCampaign.id,
          phone: "15550003001",
          name: "Grace",
          variables: { name: "Grace", city: "Denver" },
        })
        .returning();

      await assert.rejects(
        () =>
          addCampaignLeadsToCampaign(tx, cancelledCampaign.id, tenant.id, userId, [
            { phone: "15550003002", name: "Heidi", variables: { name: "Heidi", city: "Seattle" } },
          ]),
        (err) => err?.status === 409,
      );

      await assert.rejects(
        () => removeCampaignLeadsFromCampaign(tx, cancelledCampaign.id, tenant.id, [cancelledLead.id]),
        (err) => err?.status === 409,
      );

      throw new RollbackSentinel();
    });
  } catch (err) {
    if (err instanceof RollbackSentinel) {
      console.log("campaign-leads.integration.mjs: all assertions passed (rolled back cleanly)");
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
