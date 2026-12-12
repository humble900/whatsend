import { z } from "zod";
import { db } from "@/db";
import { campaigns, campaignAccounts, campaignLeads, outboundMessages, whatsappInstances } from "@/db/schema";
import { and, eq, inArray, sql, asc, isNull } from "drizzle-orm";
import { MessagingError, createOutbound } from "./outbound-service";
import { outboundPayloadSchema, phoneSchema, payloadPreview, type OutboundPayload } from "./messaging-contracts";
import { createHash } from 'node:crypto';
import {sharedCampaignMediaReady,storeCampaignAsset,type StoredPayload} from './campaign-assets';
import { injectVariables, parseSpintax } from "./spintax";
import { leadVariables, missingVariables } from './campaign-personalization';
import { assertCampaignWorkerAvailable } from "./queue";
import { senderIdsSchema, prepareCampaignPlan, prepareOutboxMessageUpdates, campaignAllowance, type RotationVariant } from './campaign-rotation';
import {campaignSenderUsage} from './campaign-usage';
import { effectiveInstanceDailyLimit } from './instance-health';

function setupSignature(campaign: unknown, leads: { id: string }[], links: { instanceId: string }[]) {
  return createHash('sha256').update(JSON.stringify({campaign,leads:[...leads].sort((a,b)=>a.id.localeCompare(b.id)),accounts:links.map(link=>link.instanceId).sort()})).digest('hex');
}

export async function insertCampaignOutbox(transaction:Pick<typeof db,'execute'>,prepared:{inst:{id:string};lead:{phone:string};payload:StoredPayload}[],context:{tenantId:string;campaignId:string;userId?:string},sequenceOffset=0){
 let batch:{instance_id:string;remote_jid:string;request_key:string;request_hash:string;payload:StoredPayload;message_text:string;campaign_sequence:number}[]=[];let bytes=0;
 const flush=async()=>{
  if(!batch.length)return;
  await transaction.execute(sql`insert into outbound_messages (tenant_id,instance_id,campaign_id,request_key,request_hash,remote_jid,payload,message_text,consent_confirmed_by,campaign_sequence)
    select ${context.tenantId}::uuid,x.instance_id,${context.campaignId}::uuid,x.request_key,x.request_hash,x.remote_jid,x.payload,x.message_text,${context.userId||null}::uuid,x.campaign_sequence
    from jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) as x(instance_id uuid,remote_jid text,request_key text,request_hash text,payload jsonb,message_text text,campaign_sequence integer)
    on conflict do nothing`);batch=[];bytes=0;
 };
 for(let index=0;index<prepared.length;index++){
  const item=prepared[index],serialized=JSON.stringify(item.payload),size=Buffer.byteLength(serialized)+Buffer.byteLength(JSON.stringify(payloadPreview(item.payload)))+500;
  if(batch.length&&(batch.length>=1000||bytes+size>4*1024*1024))await flush();
  batch.push({instance_id:item.inst.id,remote_jid:item.lead.phone+'@s.whatsapp.net',request_key:'campaign-'+context.campaignId+'-'+item.lead.phone,request_hash:createHash('sha256').update(serialized).digest('hex'),payload:item.payload,message_text:payloadPreview(item.payload),campaign_sequence:sequenceOffset+index});bytes+=size;
 }
 await flush();
}

const windowSchema = z.object({ start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }).refine(value => value.start !== value.end, "A sending window must have a duration.");
export const campaignEditSchema = z.object({ name: z.string().trim().min(1).max(120).optional(), spintaxTemplate: z.string().max(4096).optional(), payload: outboundPayloadSchema.optional(), instanceIds: senderIdsSchema.optional(), stopOnReply: z.boolean().optional(), dailyLimitPerAccount: z.number().int().min(1).max(1000).optional(), delayMode: z.enum(["smart", "custom"]).optional(), customDelayMin: z.number().min(1).max(300).optional(), customDelayMax: z.number().min(1).max(300).optional(), sendingWindows: z.array(windowSchema).min(1).max(10).optional(), timezone: z.string().refine(value => { try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; } }, "Choose a valid timezone.").optional(), status: z.enum(["paused", "running", "cancelled"]).optional(), requeueFailed: z.boolean().optional(), resumeAfterSave: z.boolean().optional(), variants: z.array(z.object({ id: z.string().min(1).max(100), label: z.string().min(1).max(100), enabled: z.boolean().optional(), spintaxTemplate: z.string().max(4096), weight: z.number().int().min(1).max(100), payload: z.union([outboundPayloadSchema,z.object({type:z.literal("text"),text:z.string().max(4096)})]).optional() })).max(20).refine(variants=>new Set(variants.map(variant=>variant.id)).size===variants.length,"Variant IDs must be unique.").optional(), variantMode: z.enum(["round_robin", "weighted", "account_locked"]).optional() });
export const campaignLeadSchema = z.object({ contacts: z.array(z.object({ phone: phoneSchema, name: z.string().max(255).optional(), variables: z.record(z.string(), z.string().max(4096)).optional() })).min(1).max(10000) });
export const campaignReassignSchema = z.object({
  targetInstanceIds: senderIdsSchema.pipe(z.array(z.uuid()).min(1, "Select at least one connected sending account.")),
  includeFailed: z.boolean().default(false),
  includeMissingLeads: z.boolean().default(false),
  resumeAfterReassign: z.boolean().default(false),
});
export async function getCampaign(id: string, tenantId: string, database: Pick<typeof db,'query'> = db) {
  z.uuid().parse(id);
  const campaign = await database.query.campaigns.findFirst({ where: and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId)) });
  if (!campaign) throw new MessagingError("Campaign was not found.", 404);
  return campaign;
}
export async function getCampaignContext(id:string,tenantId:string){
 z.uuid().parse(id);
 const campaign=await db.query.campaigns.findFirst({where:and(eq(campaigns.id,id),eq(campaigns.tenantId,tenantId)),columns:{id:true,timezone:true,status:true}});
 if(!campaign)throw new MessagingError('Campaign was not found.',404);return campaign;
}
export async function campaignAnalytics(id: string, tenantId: string, database: Pick<typeof db,'select'|'execute'> = db, includeReplies=true) {
  const rows = await database.select({ status: outboundMessages.status, count: sql<number>`count(*)::int` }).from(outboundMessages).where(and(eq(outboundMessages.campaignId, id), eq(outboundMessages.tenantId, tenantId))).groupBy(outboundMessages.status);
  const replyRows=includeReplies?await database.execute(sql`select count(*)::int as count from outbound_messages o where o.tenant_id=${tenantId} and o.campaign_id=${id} and o.sent_at is not null and exists(select 1 from messages m where m.tenant_id=o.tenant_id and m.instance_id=o.instance_id and m.remote_jid=o.remote_jid and m.is_from_me=false and m.message_type<>'reaction' and m.created_at>o.sent_at)`):[];
  const counts = Object.fromEntries(rows.map(row => [row.status, row.count]));
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  const sent = (counts.sent || 0) + (counts.delivered || 0) + (counts.read || 0);
  const processed = sent + (counts.failed || 0) + (counts.skipped || 0) + (counts.cancelled || 0);
  return { total, sent, replied:Number(replyRows[0]?.count||0), cancelled:counts.cancelled||0, failed: counts.failed || 0, skipped: counts.skipped || 0, uncertain: counts.uncertain || 0, delivered: (counts.delivered || 0) + (counts.read || 0), read: counts.read || 0, queued: (counts.queued || 0) + (counts.sending || 0), processed, progress: total ? Math.round(processed / total * 100) : 0 };
}
export async function refreshCampaignProgress(id: string, tenantId: string) {
  await db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${id}))`);
    const campaign=await tx.query.campaigns.findFirst({where:and(eq(campaigns.id,id),eq(campaigns.tenantId,tenantId)),columns:{status:true}});
    if(!campaign)throw new MessagingError('Campaign was not found.',404);
    const analytics=await campaignAnalytics(id,tenantId,tx,false);
    await tx.update(campaigns).set({contactsProcessed:analytics.processed,...(analytics.uncertain&&campaign.status==='running'?{status:'paused'}:analytics.total&&analytics.processed===analytics.total&&campaign.status!=='cancelled'?{status:'completed',completedAt:new Date()}:{})}).where(and(eq(campaigns.id,id),eq(campaigns.tenantId,tenantId)));
  });
}
async function persistSharedMediaAssets(tenantId: string, items: { payload: StoredPayload }[], database: Parameters<typeof storeCampaignAsset>[2] = db) {
  if (!(await sharedCampaignMediaReady())) return;
  const assets = new Map<string, string>();
  for (const item of items) {
    const field = item.payload.type === 'media' ? 'media' : item.payload.type === 'audio' ? 'audio' : item.payload.type === 'sticker' ? 'sticker' : null;
    if (!field) continue;
    const data = (item.payload as unknown as Record<string, string>)[field];
    if (data.startsWith('https://') || data.length < 4096) continue;
    let assetId = assets.get(data);
    if (!assetId) {
      const stored = await storeCampaignAsset(tenantId, item.payload, database);
      assetId = stored._assetId!;
      assets.set(data, assetId);
    }
    item.payload = { ...item.payload, [field]: `asset:${assetId}`, _assetId: assetId };
  }
}

export async function updateCampaignOutboxPayloads(
  transaction: Pick<typeof db, 'execute'>,
  updates: { id: string; payload: StoredPayload }[],
  context: { tenantId: string; campaignId: string; requeueFailed: boolean },
) {
  let batch: { id: string; payload: StoredPayload; message_text: string; request_hash: string }[] = [];
  let bytes = 0;
  const flush = async () => {
    if (!batch.length) return;
    const allowedStatuses = context.requeueFailed ? sql`('queued', 'failed')` : sql`('queued')`;
    await transaction.execute(sql`update outbound_messages as o
      set payload = x.payload,
          message_text = x.message_text,
          request_hash = x.request_hash,
          status = 'queued',
          attempts = case when o.status = 'failed' then 0 else o.attempts end,
          last_error = case when o.status = 'failed' then null else o.last_error end,
          updated_at = now()
      from jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) as x(id uuid, payload jsonb, message_text text, request_hash text)
      where o.id = x.id
        and o.tenant_id = ${context.tenantId}::uuid
        and o.campaign_id = ${context.campaignId}::uuid
        and o.status in ${allowedStatuses}`);
    batch = [];
    bytes = 0;
  };
  for (const item of updates) {
    const serialized = JSON.stringify(item.payload);
    const preview = payloadPreview(item.payload);
    const size = Buffer.byteLength(serialized) + Buffer.byteLength(JSON.stringify(preview)) + 500;
    if (batch.length && (batch.length >= 1000 || bytes + size > 4 * 1024 * 1024)) await flush();
    batch.push({ id: item.id, payload: item.payload, message_text: preview, request_hash: createHash('sha256').update(serialized).digest('hex') });
    bytes += size;
  }
  await flush();
}

type CampaignEditTx = Pick<typeof db, 'query' | 'select' | 'update' | 'insert' | 'delete' | 'execute'>;

/** Updates message templates on a paused/completed campaign and re-renders unsent/failed outbox rows. */
export async function updateStartedCampaignMessages(
  tx: CampaignEditTx,
  id: string,
  tenantId: string,
  input: z.infer<typeof campaignEditSchema>,
) {
  const fresh = await tx.query.campaigns.findFirst({ where: and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId)) });
  if (!fresh) throw new MessagingError("Campaign was not found.", 404);
  if (fresh.status === "running") throw new MessagingError("Pause this campaign before editing its message sequence.", 409);
  if (fresh.status === "cancelled") throw new MessagingError("Cancelled campaigns cannot be edited.", 409);
  if (!["paused", "completed"].includes(fresh.status)) throw new MessagingError("Message sequences can only be edited on a draft, paused, or completed campaign.", 409);

  const activeSend = await tx.query.outboundMessages.findFirst({
    where: and(eq(outboundMessages.campaignId, id), eq(outboundMessages.tenantId, tenantId), eq(outboundMessages.status, "sending")),
    columns: { id: true },
  });
  if (activeSend) throw new MessagingError("A message is currently being sent. Wait a moment and try again.", 409);

  if (input.resumeAfterSave) {
    const uncertain = await tx.query.outboundMessages.findFirst({
      where: and(eq(outboundMessages.campaignId, id), eq(outboundMessages.tenantId, tenantId), eq(outboundMessages.status, "uncertain")),
      columns: { id: true },
    });
    if (uncertain) throw new MessagingError("Review uncertain deliveries before resuming this campaign.", 409);
  }

  const requeueFailed = Boolean(input.requeueFailed);
  const targetStatuses = requeueFailed ? ["queued", "failed"] : ["queued"];
  const targetRows = await tx.query.outboundMessages.findMany({
    where: and(eq(outboundMessages.campaignId, id), eq(outboundMessages.tenantId, tenantId), inArray(outboundMessages.status, targetStatuses)),
    orderBy: [asc(outboundMessages.campaignSequence), asc(outboundMessages.createdAt), asc(outboundMessages.id)],
    columns: { id: true, instanceId: true, remoteJid: true },
  });

  if (!targetRows.length) {
    const hasFailed = !requeueFailed && Boolean(await tx.query.outboundMessages.findFirst({
      where: and(eq(outboundMessages.campaignId, id), eq(outboundMessages.tenantId, tenantId), eq(outboundMessages.status, "failed")),
      columns: { id: true },
    }));
    throw new MessagingError(
      hasFailed
        ? "Enable 'Re-queue failed recipients' to update and retry failed messages."
        : "All recipients in this campaign have already been processed.",
      409,
    );
  }

  const [leads, links] = await Promise.all([
    tx.query.campaignLeads.findMany({ where: and(eq(campaignLeads.campaignId, id), eq(campaignLeads.tenantId, tenantId)) }),
    tx.query.campaignAccounts.findMany({ where: eq(campaignAccounts.campaignId, id) }),
  ]);
  const leadByJid = new Map(leads.map(lead => [`${lead.phone}@s.whatsapp.net`, { phone: lead.phone, name: lead.name, variables: lead.variables as Record<string, string> }]));
  const accountOrder = links.map(link => link.instanceId).sort((a, b) => a.localeCompare(b));

  const nextVariants = input.payload
    ? [{ id: "default", label: "Default", weight: 100, spintaxTemplate: input.payload.type === "text" ? input.payload.text : "", payload: input.payload }]
    : (input.variants ?? (fresh.variants as RotationVariant[]));
  const nextSpintax = input.payload
    ? (input.payload.type === "text" ? input.payload.text : "")
    : (input.spintaxTemplate ?? fresh.spintaxTemplate);
  const nextVariantMode = input.variantMode ?? fresh.variantMode;

  let prepared: { id: string; payload: StoredPayload }[];
  try {
    prepared = prepareOutboxMessageUpdates(
      targetRows.map(row => ({
        id: row.id,
        instanceId: row.instanceId,
        lead: leadByJid.get(row.remoteJid) || { phone: row.remoteJid.split("@")[0], name: null, variables: {} },
      })),
      accountOrder,
      nextVariants,
      nextVariantMode,
      nextSpintax,
    ).map(item => ({ id: item.id, payload: { ...item.payload, _variantId: item.variantId } as StoredPayload }));
  } catch (error) {
    throw new MessagingError(error instanceof Error ? error.message : "Could not prepare updated message sequence.", 400);
  }

  await persistSharedMediaAssets(tenantId, prepared, tx);
  await updateCampaignOutboxPayloads(tx, prepared, { tenantId, campaignId: id, requeueFailed });
  const analytics = await campaignAnalytics(id, tenantId, tx, false);
  const nextStatus = input.resumeAfterSave ? "running" : (fresh.status === "completed" && analytics.queued > 0 ? "paused" : (input.status ?? fresh.status));

  await tx.update(campaigns).set({
    ...(input.name !== undefined ? { name: input.name } : {}),
    variants: nextVariants,
    spintaxTemplate: nextSpintax,
    variantMode: nextVariantMode,
    contactsProcessed: analytics.processed,
    status: nextStatus,
    ...(analytics.queued > 0 ? { completedAt: null } : {}),
  }).where(and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId)));

  return { updatedCount: prepared.length, status: nextStatus };
}

type CampaignLeadTx = CampaignEditTx & Pick<typeof db, 'delete'>;

/** Adds recipients to a draft or started campaign, preparing outbox deliveries for non-drafts. */
export async function addCampaignLeadsToCampaign(
  tx: CampaignLeadTx,
  id: string,
  tenantId: string,
  userId: string | undefined,
  contacts: z.infer<typeof campaignLeadSchema>["contacts"],
) {
  const fresh = await tx.query.campaigns.findFirst({ where: and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId)) });
  if (!fresh) throw new MessagingError("Campaign was not found.", 404);
  if (fresh.status === "cancelled") throw new MessagingError("Cancelled campaigns cannot be edited.", 409);

  const unique = [...new Map(contacts.map(lead => [lead.phone, lead])).values()];
  if (fresh.status === "draft") {
    let addedCount = 0;
    for (let offset = 0; offset < unique.length; offset += 500) {
      const inserted = await tx
        .insert(campaignLeads)
        .values(unique.slice(offset, offset + 500).map(lead => ({ campaignId: id, tenantId, phone: lead.phone, name: lead.name, variables: lead.variables || {} })))
        .onConflictDoNothing()
        .returning({ id: campaignLeads.id });
      addedCount += inserted.length;
    }
    const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(campaignLeads).where(eq(campaignLeads.campaignId, id));
    await tx.update(campaigns).set({ totalContacts: count }).where(eq(campaigns.id, id));
    return { count, addedCount, skippedDuplicates: unique.length - addedCount, status: fresh.status };
  }

  if (!["running", "paused", "completed"].includes(fresh.status)) {
    throw new MessagingError("Recipients cannot be added in the current campaign state.", 409);
  }

  const phones = unique.map(lead => lead.phone);
  const requestKeys = phones.map(phone => `campaign-${id}-${phone}`);
  const [existingLeads, existingOutbound, links] = await Promise.all([
    tx.query.campaignLeads.findMany({ where: and(eq(campaignLeads.campaignId, id), eq(campaignLeads.tenantId, tenantId), inArray(campaignLeads.phone, phones)), columns: { phone: true } }),
    tx.query.outboundMessages.findMany({ where: and(eq(outboundMessages.tenantId, tenantId), inArray(outboundMessages.requestKey, requestKeys)), columns: { requestKey: true } }),
    tx.query.campaignAccounts.findMany({ where: eq(campaignAccounts.campaignId, id) }),
  ]);

  const knownPhones = new Set(existingLeads.map(row => row.phone));
  const knownKeys = new Set(existingOutbound.map(row => row.requestKey));
  const toAdd = unique.filter(lead => !knownPhones.has(lead.phone) && !knownKeys.has(`campaign-${id}-${lead.phone}`));

  if (!toAdd.length) {
    const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(campaignLeads).where(eq(campaignLeads.campaignId, id));
    return { count, addedCount: 0, skippedDuplicates: unique.length, status: fresh.status };
  }

  const instances = links.length
    ? await tx.query.whatsappInstances.findMany({ where: and(eq(whatsappInstances.tenantId, tenantId), inArray(whatsappInstances.id, links.map(link => link.instanceId))) })
    : [];
  if (!instances.length) throw new MessagingError("Choose sending accounts before adding recipients.", 409);
  const connected = instances.filter(instance => instance.status === "connected");
  if (fresh.status === "running" && !connected.length) {
    throw new MessagingError("Reconnect at least one sending account before adding recipients to a running campaign.", 409);
  }

  const targetAccounts = connected.length ? connected : instances;
  const usage = await campaignSenderUsage(tenantId, id, fresh.timezone, undefined, tx);
  const orderedInstances = [...targetAccounts]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(instance => {
      const used = usage.get(instance.id) || { accountUsed: 0, campaignUsed: 0 };
      const { effectiveLimit } = effectiveInstanceDailyLimit(instance.dailyLimit, instance.warmupEnabled, instance.connectedAt ?? instance.createdAt);
      return { ...instance, availableToday: campaignAllowance(effectiveLimit, fresh.dailyLimitPerAccount, used.accountUsed, used.campaignUsed) };
    });

  let prepared: { inst: { id: string }; lead: { phone: string }; payload: StoredPayload }[];
  try {
    prepared = prepareCampaignPlan(
      orderedInstances,
      toAdd.map(lead => ({ ...lead, variables: lead.variables || {} })),
      fresh.variants as RotationVariant[],
      fresh.variantMode,
      fresh.spintaxTemplate,
    ).map(item => ({ ...item, payload: { ...item.payload, _variantId: item.variantId } as StoredPayload }));
  } catch (error) {
    throw new MessagingError(error instanceof Error ? error.message : "Could not prepare messages for the new recipients.", 400);
  }

  await persistSharedMediaAssets(tenantId, prepared, tx);

  for (let offset = 0; offset < toAdd.length; offset += 500) {
    await tx
      .insert(campaignLeads)
      .values(toAdd.slice(offset, offset + 500).map(lead => ({ campaignId: id, tenantId, phone: lead.phone, name: lead.name, variables: lead.variables || {} })))
      .onConflictDoNothing();
  }

  const seqRows = await tx.execute(sql`select coalesce(max(campaign_sequence), -1)::int as max_seq from outbound_messages where campaign_id = ${id}::uuid and tenant_id = ${tenantId}::uuid`);
  const nextSequence = Number((seqRows[0] as { max_seq?: number } | undefined)?.max_seq ?? -1) + 1;
  await insertCampaignOutbox(tx, prepared, { tenantId, campaignId: id, userId }, nextSequence);

  const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(campaignLeads).where(eq(campaignLeads.campaignId, id));
  const analytics = await campaignAnalytics(id, tenantId, tx, false);
  const nextStatus = fresh.status === "completed" ? "paused" : fresh.status;
  await tx.update(campaigns).set({
    totalContacts: count,
    contactsProcessed: analytics.processed,
    status: nextStatus,
    ...(fresh.status === "completed" ? { completedAt: null } : {}),
  }).where(and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId)));

  return { count, addedCount: prepared.length, skippedDuplicates: unique.length - toAdd.length, status: nextStatus };
}

/** Removes unsent (queued/failed) recipients from a draft or started campaign while preserving sent history. */
export async function removeCampaignLeadsFromCampaign(
  tx: CampaignLeadTx,
  id: string,
  tenantId: string,
  leadIds: string[],
) {
  const fresh = await tx.query.campaigns.findFirst({ where: and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId)) });
  if (!fresh) throw new MessagingError("Campaign was not found.", 404);
  if (fresh.status === "cancelled") throw new MessagingError("Cancelled campaigns cannot be edited.", 409);

  if (fresh.status === "draft") {
    const deleted = await tx
      .delete(campaignLeads)
      .where(and(eq(campaignLeads.campaignId, id), eq(campaignLeads.tenantId, tenantId), inArray(campaignLeads.id, leadIds)))
      .returning({ id: campaignLeads.id });
    const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(campaignLeads).where(eq(campaignLeads.campaignId, id));
    await tx.update(campaigns).set({ totalContacts: count }).where(eq(campaigns.id, id));
    return { count, removedCount: deleted.length, status: fresh.status };
  }

  if (!["running", "paused", "completed"].includes(fresh.status)) {
    throw new MessagingError("Recipients cannot be removed in the current campaign state.", 409);
  }

  const targetLeads = await tx.query.campaignLeads.findMany({
    where: and(eq(campaignLeads.campaignId, id), eq(campaignLeads.tenantId, tenantId), inArray(campaignLeads.id, leadIds)),
    columns: { id: true, phone: true },
  });
  if (!targetLeads.length) {
    const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(campaignLeads).where(eq(campaignLeads.campaignId, id));
    return { count, removedCount: 0, status: fresh.status };
  }

  const jids = targetLeads.map(lead => `${lead.phone}@s.whatsapp.net`);
  const outbound = await tx.query.outboundMessages.findMany({
    where: and(eq(outboundMessages.campaignId, id), eq(outboundMessages.tenantId, tenantId), inArray(outboundMessages.remoteJid, jids)),
    columns: { id: true, status: true },
  });

  if (outbound.some(row => ["sending", "uncertain"].includes(row.status))) {
    throw new MessagingError("One or more selected recipients are currently sending or awaiting delivery confirmation.", 409);
  }
  if (outbound.some(row => ["sent", "delivered", "read", "skipped"].includes(row.status))) {
    throw new MessagingError("Only queued or failed recipients can be removed after launch. Already-processed recipients are kept for delivery tracking.", 409);
  }

  if (outbound.length) {
    await tx.delete(outboundMessages).where(
      and(
        eq(outboundMessages.campaignId, id),
        eq(outboundMessages.tenantId, tenantId),
        inArray(outboundMessages.id, outbound.map(row => row.id)),
        inArray(outboundMessages.status, ["queued", "failed", "cancelled"]),
      ),
    );
  }

  const deleted = await tx
    .delete(campaignLeads)
    .where(and(eq(campaignLeads.campaignId, id), eq(campaignLeads.tenantId, tenantId), inArray(campaignLeads.id, targetLeads.map(lead => lead.id))))
    .returning({ id: campaignLeads.id });

  const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(campaignLeads).where(eq(campaignLeads.campaignId, id));
  const analytics = await campaignAnalytics(id, tenantId, tx, false);
  const completedNow = fresh.status === "running" && analytics.total > 0 && analytics.processed === analytics.total;
  const nextStatus = completedNow ? "completed" : fresh.status;
  await tx.update(campaigns).set({
    totalContacts: count,
    contactsProcessed: analytics.processed,
    status: nextStatus,
    ...(completedNow ? { completedAt: new Date() } : {}),
  }).where(and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId)));

  return { count, removedCount: deleted.length, status: nextStatus };
}

export async function launchCampaign(id: string, tenantId: string, userId: string, consent: boolean) {
  if (!consent) throw new MessagingError("Confirm that every recipient opted in before launching.");
  const campaign = await getCampaign(id, tenantId);
  if (campaign.status !== "draft") throw new MessagingError("Only a draft campaign can be launched.", 409);
  const leads = await db.query.campaignLeads.findMany({ where: and(eq(campaignLeads.campaignId, id), eq(campaignLeads.tenantId, tenantId)),orderBy:[asc(campaignLeads.createdAt),asc(campaignLeads.id)] });
  if (!leads.length) throw new MessagingError("Add recipients before launching.");
  const links = await db.query.campaignAccounts.findMany({ where: eq(campaignAccounts.campaignId, id) });
  const instances = links.length ? await db.query.whatsappInstances.findMany({ where: and(eq(whatsappInstances.tenantId, tenantId), eq(whatsappInstances.status, "connected"), inArray(whatsappInstances.id, links.map(link => link.instanceId))) }) : [];
  if (instances.length !== links.length || !instances.length) throw new MessagingError("Choose connected WhatsApp accounts before launching.");
  if (campaign.customDelayMin > campaign.customDelayMax) throw new MessagingError("Minimum pacing cannot exceed maximum pacing.");
  const signature = setupSignature(campaign, leads, links);
  const usage=await campaignSenderUsage(tenantId,id,campaign.timezone);
  const orderedInstances = [...instances].sort((a,b)=>a.id.localeCompare(b.id)).map(instance=>{const used=usage.get(instance.id)||{accountUsed:0,campaignUsed:0};const {effectiveLimit}=effectiveInstanceDailyLimit(instance.dailyLimit,instance.warmupEnabled,instance.connectedAt??instance.createdAt);return {...instance,availableToday:campaignAllowance(effectiveLimit,campaign.dailyLimitPerAccount,used.accountUsed,used.campaignUsed)};});
  let prepared;
  try { prepared = prepareCampaignPlan(orderedInstances, leads.map(lead=>({...lead,variables:lead.variables as Record<string,string>})), campaign.variants as RotationVariant[], campaign.variantMode, campaign.spintaxTemplate).map(item=>({...item,payload:{...item.payload,_variantId:item.variantId} as StoredPayload})); }
  catch(error){throw new MessagingError(error instanceof Error?error.message:'Could not prepare campaign.');}
  await assertCampaignWorkerAvailable(true);
  await persistSharedMediaAssets(tenantId, prepared);
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${id}))`);
    const current = await tx.query.campaigns.findFirst({ where: eq(campaigns.id, id) });
    if (current?.status !== "draft") throw new MessagingError("Campaign is already launched.", 409);
    const [currentLeads,currentLinks]=await Promise.all([
      tx.query.campaignLeads.findMany({where:and(eq(campaignLeads.campaignId,id),eq(campaignLeads.tenantId,tenantId))}),
      tx.query.campaignAccounts.findMany({where:eq(campaignAccounts.campaignId,id)}),
    ]);
    if(setupSignature(current,currentLeads,currentLinks)!==signature)throw new MessagingError('Campaign setup changed while launching. Review the latest setup and launch again.',409);
    // Outbox rows are prepared before running; the worker recovers queue interruptions.
    await insertCampaignOutbox(tx,prepared,{tenantId,campaignId:id,userId});
    await tx.update(campaigns).set({ status: "running", startedAt: new Date(), consentConfirmedAt: new Date(), totalContacts: leads.length }).where(eq(campaigns.id, id));
  });
  const outbound = await db.query.outboundMessages.findMany({ where: and(eq(outboundMessages.campaignId, id), eq(outboundMessages.tenantId, tenantId), eq(outboundMessages.status, "queued")), columns: { id: true } });
  // The cloud worker claims these durable rows; local web servers need no
  // network access to Railway's private Redis and cannot lose a launch on exit.
  return { campaignId: id, queuedContacts: outbound.length };
}

export async function campaignFailoverSummary(
  id: string,
  tenantId: string,
  campaignStatus: string,
  database: Pick<typeof db, "execute"> = db,
) {
  if (campaignStatus === "draft" || campaignStatus === "cancelled") {
    return { unavailableQueuedCount: 0, unavailableFailedCount: 0, missingOutboxCount: 0 };
  }
  const [outboxRows, missingRows] = await Promise.all([
    database.execute(sql`
      select
        count(*) filter (where om.status = 'queued' and (wi.status <> 'connected' or wi.archived_at is not null))::int as queued_count,
        count(*) filter (where om.status = 'failed' and (wi.status <> 'connected' or wi.archived_at is not null))::int as failed_count
      from outbound_messages om
      join whatsapp_instances wi on wi.id = om.instance_id
      where om.tenant_id = ${tenantId} and om.campaign_id = ${id}
    `),
    database.execute(sql`
      select count(*)::int as missing_count
      from campaign_leads cl
      where cl.tenant_id = ${tenantId}
        and cl.campaign_id = ${id}
        and not exists (
          select 1 from outbound_messages om
          where om.tenant_id = ${tenantId}
            and om.campaign_id = ${id}
            and om.remote_jid = cl.phone || '@s.whatsapp.net'
        )
    `),
  ]);
  return {
    unavailableQueuedCount: Number(outboxRows[0]?.queued_count || 0),
    unavailableFailedCount: Number(outboxRows[0]?.failed_count || 0),
    missingOutboxCount: Number(missingRows[0]?.missing_count || 0),
  };
}

async function orderedTargetsWithAllowance(
  tx: Pick<typeof db, "execute">,
  id: string,
  tenantId: string,
  campaign: { timezone: string; dailyLimitPerAccount: number },
  targetInstances: Array<{
    id: string;
    dailyLimit: number;
    warmupEnabled: boolean;
    connectedAt: Date | null;
    createdAt: Date;
  }>,
) {
  const usage = await campaignSenderUsage(tenantId, id, campaign.timezone, undefined, tx);
  return [...targetInstances]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((instance) => {
      const used = usage.get(instance.id) || { accountUsed: 0, campaignUsed: 0 };
      const { effectiveLimit } = effectiveInstanceDailyLimit(
        instance.dailyLimit,
        instance.warmupEnabled,
        instance.connectedAt ?? instance.createdAt,
      );
      return {
        ...instance,
        availableToday: campaignAllowance(
          effectiveLimit,
          campaign.dailyLimitPerAccount,
          used.accountUsed,
          used.campaignUsed,
        ),
      };
    });
}

async function distributeRowsAcrossAccounts(
  tx: Pick<typeof db, "execute">,
  id: string,
  tenantId: string,
  orderedTargets: { id: string; availableToday?: number }[],
  rows: { id: string }[],
  allowedStatuses: string[],
  nextSeqStart: number,
) {
  if (!rows.length) return nextSeqStart;
  const remaining = orderedTargets.map((acc) =>
    Math.max(0, Math.floor(acc.availableToday ?? Infinity)),
  );
  const eligible = orderedTargets.map((_, idx) => idx).filter((idx) => remaining[idx] > 0);
  let pointer = 0;
  let fallback = 0;
  let nextSeq = nextSeqStart;

  const updates: { id: string; instance_id: string; campaign_sequence: number }[] = [];
  for (const row of rows) {
    let chosenIdx: number;
    if (eligible.length) {
      chosenIdx = eligible[pointer];
      remaining[chosenIdx]--;
      if (remaining[chosenIdx] === 0) {
        eligible.splice(pointer, 1);
        pointer = eligible.length ? pointer % eligible.length : 0;
      } else {
        pointer = (pointer + 1) % eligible.length;
      }
    } else {
      chosenIdx = fallback++ % orderedTargets.length;
    }
    updates.push({
      id: row.id,
      instance_id: orderedTargets[chosenIdx].id,
      campaign_sequence: nextSeq++,
    });
  }

  for (let offset = 0; offset < updates.length; offset += 1000) {
    const batch = updates.slice(offset, offset + 1000);
    await tx.execute(sql`
      update outbound_messages as o
      set instance_id = x.instance_id,
          campaign_sequence = x.campaign_sequence,
          status = 'queued',
          attempts = case when o.status = 'failed' then 0 else o.attempts end,
          last_error = case when o.status = 'failed' then null else o.last_error end,
          updated_at = now()
      from jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) as x(id uuid, instance_id uuid, campaign_sequence integer)
      where o.id = x.id
        and o.tenant_id = ${tenantId}::uuid
        and o.campaign_id = ${id}::uuid
        and o.status in ${sql`(${sql.join(allowedStatuses.map((s) => sql`${s}`), sql`,`)})`}
    `);
  }
  return nextSeq;
}

/**
 * Rebalances remaining queued recipients on a started campaign when the user
 * adds or changes sending accounts in Campaign Options, without touching any
 * already-sent, delivered, read, failed, or skipped records.
 */
export async function rebalanceStartedCampaignAccounts(
  tx: CampaignEditTx,
  id: string,
  tenantId: string,
  rawInstanceIds: string[],
) {
  const instanceIds = senderIdsSchema.parse(rawInstanceIds);
  const fresh = await tx.query.campaigns.findFirst({
    where: and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId)),
  });
  if (!fresh) throw new MessagingError("Campaign was not found.", 404);
  if (fresh.status === "cancelled") {
    throw new MessagingError("Cancelled campaigns cannot be modified.", 409);
  }

  const selectedInstances = instanceIds.length
    ? await tx.query.whatsappInstances.findMany({
        where: and(
          eq(whatsappInstances.tenantId, tenantId),
          inArray(whatsappInstances.id, instanceIds),
          isNull(whatsappInstances.archivedAt),
        ),
      })
    : [];
  if (selectedInstances.length !== instanceIds.length) {
    throw new MessagingError("One or more accounts are unavailable or archived.", 404);
  }

  const queuedRows = await tx.query.outboundMessages.findMany({
    where: and(
      eq(outboundMessages.campaignId, id),
      eq(outboundMessages.tenantId, tenantId),
      eq(outboundMessages.status, "queued"),
    ),
    orderBy: [asc(outboundMessages.campaignSequence), asc(outboundMessages.createdAt), asc(outboundMessages.id)],
    columns: { id: true },
  });

  const healthyTargets = selectedInstances.filter((instance) => instance.status === "connected");
  if (queuedRows.length > 0 && !healthyTargets.length) {
    throw new MessagingError(
      "Choose at least one connected sending account while recipients remain queued.",
      409,
    );
  }

  await tx.delete(campaignAccounts).where(eq(campaignAccounts.campaignId, id));
  if (instanceIds.length) {
    await tx
      .insert(campaignAccounts)
      .values(instanceIds.map((instanceId) => ({ campaignId: id, instanceId })));
  }

  if (queuedRows.length > 0 && healthyTargets.length > 0) {
    const orderedTargets = await orderedTargetsWithAllowance(tx, id, tenantId, fresh, healthyTargets);
    const maxSeqRow = await tx.execute(
      sql`select coalesce(max(campaign_sequence), -1)::int as max_seq from outbound_messages where campaign_id=${id}`,
    );
    const nextSeq = Number(maxSeqRow[0]?.max_seq ?? -1) + 1;
    await distributeRowsAcrossAccounts(tx, id, tenantId, orderedTargets, queuedRows, ["queued"], nextSeq);
  }

  return { rebalancedCount: queuedRows.length };
}

/**
 * Reassigns unsent (and optionally failed / orphaned) campaign recipients from
 * banned, restricted, disconnected, or archived accounts onto healthy connected
 * replacement accounts without touching already-contacted recipients.
 */
export async function reassignCampaignSenders(
  tx: CampaignEditTx,
  id: string,
  tenantId: string,
  userId: string | undefined,
  rawInput: z.input<typeof campaignReassignSchema>,
) {
  const input = campaignReassignSchema.parse(rawInput);
  const fresh = await tx.query.campaigns.findFirst({ where: and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId)) });
  if (!fresh) throw new MessagingError("Campaign was not found.", 404);
  if (fresh.status === "draft") throw new MessagingError("Choose sending accounts in Options while this campaign is a draft.", 409);
  if (fresh.status === "cancelled") throw new MessagingError("Cancelled campaigns cannot be modified.", 409);
  if (fresh.status === "running") throw new MessagingError("Pause this campaign before reassigning sending accounts.", 409);

  const activeSend = await tx.query.outboundMessages.findFirst({
    where: and(eq(outboundMessages.campaignId, id), eq(outboundMessages.tenantId, tenantId), eq(outboundMessages.status, "sending")),
    columns: { id: true },
  });
  if (activeSend) throw new MessagingError("A message is currently being sent. Wait a moment and try again.", 409);

  if (input.resumeAfterReassign) {
    const uncertain = await tx.query.outboundMessages.findFirst({
      where: and(eq(outboundMessages.campaignId, id), eq(outboundMessages.tenantId, tenantId), eq(outboundMessages.status, "uncertain")),
      columns: { id: true },
    });
    if (uncertain) throw new MessagingError("Review uncertain deliveries before resuming this campaign.", 409);
  }

  const targetInstances = await tx.query.whatsappInstances.findMany({
    where: and(
      eq(whatsappInstances.tenantId, tenantId),
      inArray(whatsappInstances.id, input.targetInstanceIds),
      isNull(whatsappInstances.archivedAt),
    ),
  });
  if (targetInstances.length !== input.targetInstanceIds.length) {
    throw new MessagingError("One or more replacement accounts were not found.", 404);
  }
  if (targetInstances.some(instance => instance.status !== "connected")) {
    throw new MessagingError("Only connected WhatsApp accounts can take over sending.", 409);
  }

  const [links, existingOutbox, allLeads] = await Promise.all([
    tx.query.campaignAccounts.findMany({ where: eq(campaignAccounts.campaignId, id) }),
    tx.query.outboundMessages.findMany({
      where: and(eq(outboundMessages.campaignId, id), eq(outboundMessages.tenantId, tenantId)),
      orderBy: [asc(outboundMessages.campaignSequence), asc(outboundMessages.createdAt), asc(outboundMessages.id)],
      columns: { id: true, instanceId: true, remoteJid: true, status: true, campaignSequence: true },
    }),
    tx.query.campaignLeads.findMany({
      where: and(eq(campaignLeads.campaignId, id), eq(campaignLeads.tenantId, tenantId)),
      orderBy: [asc(campaignLeads.createdAt), asc(campaignLeads.id)],
    }),
  ]);

  const referencedIds = [...new Set([...links.map(l => l.instanceId), ...existingOutbox.map(o => o.instanceId)])];
  const referencedInstances = referencedIds.length
    ? await tx.query.whatsappInstances.findMany({
        where: and(eq(whatsappInstances.tenantId, tenantId), inArray(whatsappInstances.id, referencedIds)),
        columns: { id: true, status: true, archivedAt: true },
      })
    : [];

  const unavailableIds = new Set(
    referencedInstances
      .filter(i => i.status !== "connected" || i.archivedAt !== null)
      .map(i => i.id),
  );

  const alreadyContactedJids = new Set(
    existingOutbox
      .filter(o => ["sent", "delivered", "read", "skipped", "sending", "uncertain"].includes(o.status))
      .map(o => o.remoteJid),
  );

  const targetStatuses = input.includeFailed ? ["queued", "failed"] : ["queued"];
  const reassignableRows = existingOutbox.filter(
    row =>
      targetStatuses.includes(row.status) &&
      unavailableIds.has(row.instanceId) &&
      !alreadyContactedJids.has(row.remoteJid),
  );

  const orderedTargets = await orderedTargetsWithAllowance(tx, id, tenantId, fresh, targetInstances);

  const maxSeqRow = await tx.execute(sql`select coalesce(max(campaign_sequence), -1)::int as max_seq from outbound_messages where campaign_id=${id}`);
  let nextSeq = Number(maxSeqRow[0]?.max_seq ?? -1) + 1;

  if (reassignableRows.length) {
    nextSeq = await distributeRowsAcrossAccounts(
      tx,
      id,
      tenantId,
      orderedTargets,
      reassignableRows,
      targetStatuses,
      nextSeq,
    );
  }

  let recoveredMissingCount = 0;
  if (input.includeMissingLeads) {
    const existingJids = new Set(existingOutbox.map(o => o.remoteJid));
    const missingLeads = allLeads.filter(lead => !existingJids.has(`${lead.phone}@s.whatsapp.net`));
    if (missingLeads.length) {
      let prepared;
      try {
        prepared = prepareCampaignPlan(
          orderedTargets,
          missingLeads.map(lead => ({ phone: lead.phone, name: lead.name, variables: lead.variables as Record<string, string> })),
          fresh.variants as RotationVariant[],
          fresh.variantMode,
          fresh.spintaxTemplate,
        ).map(item => ({ ...item, payload: { ...item.payload, _variantId: item.variantId } as StoredPayload }));
      } catch (error) {
        throw new MessagingError(error instanceof Error ? error.message : "Could not prepare replacement messages.");
      }
      await persistSharedMediaAssets(tenantId, prepared, tx);
      await insertCampaignOutbox(tx, prepared, { tenantId, campaignId: id, userId }, nextSeq);
      recoveredMissingCount = prepared.length;
    }
  }

  if (!reassignableRows.length && recoveredMissingCount === 0) {
    throw new MessagingError("No unsent or unrecorded recipients need reassignment on this campaign.", 409);
  }

  if (unavailableIds.size) {
    await tx.delete(campaignAccounts).where(
      and(eq(campaignAccounts.campaignId, id), inArray(campaignAccounts.instanceId, [...unavailableIds])),
    );
  }
  await tx.insert(campaignAccounts).values(
    input.targetInstanceIds.map(instanceId => ({ campaignId: id, instanceId })),
  ).onConflictDoNothing();

  const analytics = await campaignAnalytics(id, tenantId, tx, false);
  const nextStatus =
    input.resumeAfterReassign && analytics.queued > 0 && !analytics.uncertain
      ? "running"
      : analytics.queued > 0 && fresh.status === "completed"
        ? "paused"
        : analytics.total > 0 && analytics.processed === analytics.total
          ? "completed"
          : fresh.status;

  await tx.update(campaigns).set({
    status: nextStatus,
    totalContacts: Math.max(allLeads.length, analytics.total),
    contactsProcessed: analytics.processed,
    startedAt: fresh.startedAt ?? new Date(),
    completedAt: nextStatus === "completed" ? (fresh.completedAt ?? new Date()) : null,
  }).where(and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId)));

  return {
    reassignedCount: reassignableRows.length,
    recoveredMissingCount,
    totalQueued: analytics.queued,
    status: nextStatus,
  };
}
