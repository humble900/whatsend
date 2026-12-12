import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/db/index.ts';
import { tenants, whatsappInstances, campaigns, campaignAccounts, campaignLeads, outboundMessages } from '../src/db/schema.ts';
import { eq, asc } from 'drizzle-orm';
import { updateStartedCampaignMessages } from '../src/lib/campaign-service.ts';

try {
  await db.transaction(async (tx) => {
    const [tenant] = await tx.insert(tenants).values({ name: 'Campaign edit rollback fixture' }).returning();
    const [instance] = await tx.insert(whatsappInstances).values({
      tenantId: tenant.id,
      name: 'Fixture',
      evolutionInstanceId: randomUUID(),
      evolutionServerUrl: 'https://example.com',
      status: 'connected',
    }).returning();
    const [campaign] = await tx.insert(campaigns).values({
      tenantId: tenant.id,
      name: 'Edit Fixture',
      status: 'running',
      spintaxTemplate: 'Old {{name}}',
      variants: [{ id: 'v1', label: 'Variant A', weight: 100, spintaxTemplate: 'Old {{name}}', payload: { type: 'text', text: 'Old {{name}}' } }],
      totalContacts: 3,
      contactsProcessed: 2,
    }).returning();
    await tx.insert(campaignAccounts).values({ campaignId: campaign.id, instanceId: instance.id });
    await tx.insert(campaignLeads).values([
      { tenantId: tenant.id, campaignId: campaign.id, phone: '15550000001', name: 'Alice', variables: {} },
      { tenantId: tenant.id, campaignId: campaign.id, phone: '15550000002', name: 'Bob', variables: {} },
      { tenantId: tenant.id, campaignId: campaign.id, phone: '15550000003', name: 'Cara', variables: {} },
    ]);
    await tx.insert(outboundMessages).values([
      {
        tenantId: tenant.id, instanceId: instance.id, campaignId: campaign.id, campaignSequence: 0,
        requestKey: `campaign-${campaign.id}-15550000001`, requestHash: 'h1', remoteJid: '15550000001@s.whatsapp.net',
        payload: { type: 'text', text: 'Old Alice' }, messageText: 'Old Alice', status: 'sent', sentAt: new Date(),
      },
      {
        tenantId: tenant.id, instanceId: instance.id, campaignId: campaign.id, campaignSequence: 1,
        requestKey: `campaign-${campaign.id}-15550000002`, requestHash: 'h2', remoteJid: '15550000002@s.whatsapp.net',
        payload: { type: 'text', text: 'Old Bob' }, messageText: 'Old Bob', status: 'failed', lastError: 'Old error', attempts: 1,
      },
      {
        tenantId: tenant.id, instanceId: instance.id, campaignId: campaign.id, campaignSequence: 2,
        requestKey: `campaign-${campaign.id}-15550000003`, requestHash: 'h3', remoteJid: '15550000003@s.whatsapp.net',
        payload: { type: 'text', text: 'Old Cara' }, messageText: 'Old Cara', status: 'queued',
      },
    ]);

    // 1. Running campaign rejects message edit
    await assert.rejects(
      updateStartedCampaignMessages(tx, campaign.id, tenant.id, { spintaxTemplate: 'New {{name}}' }),
      /Pause this campaign before editing/
    );

    // 2. Pause and update queued only
    await tx.update(campaigns).set({ status: 'paused' }).where(eq(campaigns.id, campaign.id));
    const res1 = await updateStartedCampaignMessages(tx, campaign.id, tenant.id, {
      variants: [{ id: 'v1', label: 'Variant A', weight: 100, spintaxTemplate: 'Fixed {{name}}', payload: { type: 'text', text: 'Fixed {{name}}' } }],
      spintaxTemplate: 'Fixed {{name}}',
      requeueFailed: false,
      resumeAfterSave: false,
    });
    assert.equal(res1.updatedCount, 1);
    assert.equal(res1.status, 'paused');

    let rows = await tx.query.outboundMessages.findMany({
      where: eq(outboundMessages.campaignId, campaign.id),
      orderBy: [asc(outboundMessages.campaignSequence)],
    });
    assert.equal(rows[0].messageText, 'Old Alice');
    assert.equal(rows[0].status, 'sent');
    assert.equal(rows[1].messageText, 'Old Bob');
    assert.equal(rows[1].status, 'failed');
    assert.equal(rows[2].messageText, 'Fixed Cara');
    assert.equal(rows[2].status, 'queued');

    // 3. Completed campaign with failed row can re-queue failed + resume
    await tx.update(campaigns).set({ status: 'completed', completedAt: new Date() }).where(eq(campaigns.id, campaign.id));
    const res2 = await updateStartedCampaignMessages(tx, campaign.id, tenant.id, {
      variants: [{ id: 'v1', label: 'Variant A', weight: 100, spintaxTemplate: 'Relaunched {{name}}', payload: { type: 'text', text: 'Relaunched {{name}}' } }],
      spintaxTemplate: 'Relaunched {{name}}',
      requeueFailed: true,
      resumeAfterSave: true,
    });
    assert.equal(res2.updatedCount, 2);
    assert.equal(res2.status, 'running');

    rows = await tx.query.outboundMessages.findMany({
      where: eq(outboundMessages.campaignId, campaign.id),
      orderBy: [asc(outboundMessages.campaignSequence)],
    });
    assert.equal(rows[0].status, 'sent');
    assert.equal(rows[0].messageText, 'Old Alice');
    assert.equal(rows[1].status, 'queued');
    assert.equal(rows[1].messageText, 'Relaunched Bob');
    assert.equal(rows[1].attempts, 0);
    assert.equal(rows[1].lastError, null);
    assert.equal(rows[2].status, 'queued');
    assert.equal(rows[2].messageText, 'Relaunched Cara');

    const updatedCampaign = await tx.query.campaigns.findFirst({ where: eq(campaigns.id, campaign.id) });
    assert.equal(updatedCampaign?.status, 'running');
    assert.equal(updatedCampaign?.completedAt, null);
    assert.equal(updatedCampaign?.contactsProcessed, 1);

    // 4. Active sending row blocks edit
    await tx.update(campaigns).set({ status: 'paused' }).where(eq(campaigns.id, campaign.id));
    await tx.update(outboundMessages).set({ status: 'sending' }).where(eq(outboundMessages.id, rows[1].id));
    await assert.rejects(
      updateStartedCampaignMessages(tx, campaign.id, tenant.id, { spintaxTemplate: 'Blocked {{name}}' }),
      /currently being sent/
    );

    console.log('PASS: mid-campaign sequence editing, failed re-queue, resume/relaunch, and concurrency guards verified.');
    throw Error('CAMPAIGN_EDIT_ROLLBACK');
  });
} catch (error) {
  if (!(error instanceof Error) || error.message !== 'CAMPAIGN_EDIT_ROLLBACK') throw error;
}
console.log('All fixtures rolled back.');
process.exit(0);
