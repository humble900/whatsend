import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../src/db/index.ts";
import {
  tenants,
  whatsappInstances,
  campaigns,
  campaignAccounts,
} from "../src/db/schema.ts";
import { recordInstanceHealth } from "../src/lib/instance-health-service.ts";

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
        .values({ name: `HealthTest-${randomUUID().slice(0, 8)}` })
        .returning({ id: tenants.id });

      const [instA, instB] = await tx
        .insert(whatsappInstances)
        .values([
          {
            tenantId: tenant.id,
            name: "PrimaryLine",
            evolutionInstanceId: `evo-a-${randomUUID().slice(0, 8)}`,
            evolutionServerUrl: "http://127.0.0.1:8080",
            phoneNumber: "14155550101",
            status: "connected",
          },
          {
            tenantId: tenant.id,
            name: "BackupLine",
            evolutionInstanceId: `evo-b-${randomUUID().slice(0, 8)}`,
            evolutionServerUrl: "http://127.0.0.1:8080",
            phoneNumber: "14155550102",
            status: "connected",
          },
        ])
        .returning();

      const [singleCamp, dualCamp] = await tx
        .insert(campaigns)
        .values([
          {
            tenantId: tenant.id,
            name: "Single Sender Running",
            status: "running",
            spintaxTemplate: "Hi",
          },
          {
            tenantId: tenant.id,
            name: "Dual Sender Running",
            status: "running",
            spintaxTemplate: "Hi",
          },
        ])
        .returning();

      await tx.insert(campaignAccounts).values([
        { campaignId: singleCamp.id, instanceId: instA.id },
        { campaignId: dualCamp.id, instanceId: instA.id },
        { campaignId: dualCamp.id, instanceId: instB.id },
      ]);

      // Banning instA pauses singleCamp (0 healthy left) but leaves dualCamp running (instB healthy)
      await recordInstanceHealth(
        instA.id,
        tenant.id,
        {
          status: "banned",
          reason: "WhatsApp banned or blocked this number (403).",
        },
        tx,
      );

      const [updatedInstA] = await tx
        .select()
        .from(whatsappInstances)
        .where(eq(whatsappInstances.id, instA.id));
      assert.equal(updatedInstA.status, "banned");
      assert.equal(updatedInstA.statusReason, "WhatsApp banned or blocked this number (403).");
      assert.ok(updatedInstA.statusUpdatedAt instanceof Date);

      const [afterSingle] = await tx.select().from(campaigns).where(eq(campaigns.id, singleCamp.id));
      const [afterDual] = await tx.select().from(campaigns).where(eq(campaigns.id, dualCamp.id));
      assert.equal(afterSingle.status, "paused");
      assert.equal(afterDual.status, "running");

      // Restricting instB (the last healthy sender) pauses dualCamp
      const until = new Date(Date.now() + 30 * 60 * 1000);
      await recordInstanceHealth(
        instB.id,
        tenant.id,
        {
          status: "restricted",
          reason: "Account temporarily restricted or rate-limited (429).",
          restrictedUntil: until,
        },
        tx,
      );

      const [afterDual2] = await tx.select().from(campaigns).where(eq(campaigns.id, dualCamp.id));
      assert.equal(afterDual2.status, "paused");

      // Reconnecting instB clears statusReason and restrictedUntil
      await recordInstanceHealth(
        instB.id,
        tenant.id,
        { status: "connected" },
        tx,
      );
      const [restoredInstB] = await tx
        .select()
        .from(whatsappInstances)
        .where(eq(whatsappInstances.id, instB.id));
      assert.equal(restoredInstB.status, "connected");
      assert.equal(restoredInstB.statusReason, null);
      assert.equal(restoredInstB.restrictedUntil, null);

      throw new RollbackSentinel();
    });
  } catch (err) {
    if (err instanceof RollbackSentinel) {
      console.log("instance-health.integration.mjs: all assertions passed (rolled back cleanly)");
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
