import { createHash } from "node:crypto";
import { db } from "@/db";
import { outboundMessages, whatsappInstances, messages, blacklist, contacts,agentVoiceSettings,agentTasks } from "@/db/schema";
import { and, eq, desc, sql } from "drizzle-orm";
import { outboundPayloadSchema, payloadPreview, destinationJid, messageDestinationSchema, isOptOut, type OutboundPayload } from "./messaging-contracts";
import type { z } from "zod";
import { EvolutionError, sendEvolutionPayload } from "./evolution";
import { storeMessage, storeReceipt } from "./store-message";
import {resolveStoredPayload} from './campaign-assets';
import { campaignTypingDelayMs, classifySendFailure } from "./instance-health";
import { recordInstanceHealth } from "./instance-health-service";

export class MessagingError extends Error { constructor(message: string, public status = 400, public outboundId?: string) { super(message); } }
export async function createOutbound(input: { tenantId: string; instanceId: string; campaignId?: string; requestKey: string; payload: OutboundPayload; userId?: string } & ({ phone: string; destination?: never } | { destination: z.input<typeof messageDestinationSchema>; phone?: never })) {
  const payload = outboundPayloadSchema.parse(input.payload);
  const remoteJid = destinationJid(input.destination || { kind: "direct", phone: input.phone! });
  if (remoteJid.endsWith("@g.us") && process.env.GROUP_MESSAGING_ENABLED !== "true") throw new MessagingError("Group messaging is awaiting provider verification.", 409);
  if (remoteJid.endsWith("@g.us") && input.campaignId) throw new MessagingError("Group campaigns are not enabled.", 400);
  if(!remoteJid.endsWith("@g.us")&&"replyTo" in payload&&payload.replyTo)throw new MessagingError("Quoted replies are currently available in groups.",400);
  if(!remoteJid.endsWith("@g.us")&&"mentioned" in payload&&payload.mentioned?.length)throw new MessagingError("Member mentions require a group.",400);
  const hash = createHash("sha256").update(JSON.stringify({ instanceId: input.instanceId, remoteJid, payload })).digest("hex");
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${input.tenantId}:${input.requestKey}`}))`);
    const existing = await tx.query.outboundMessages.findFirst({ where: and(eq(outboundMessages.tenantId, input.tenantId), eq(outboundMessages.requestKey, input.requestKey)) });
    if (existing) { if (existing.requestHash !== hash) throw new MessagingError("This request ID was already used for a different message.", 409); return existing; }
    const instance = await tx.query.whatsappInstances.findFirst({ where: and(eq(whatsappInstances.id, input.instanceId), eq(whatsappInstances.tenantId, input.tenantId)) });
    if (!instance) throw new MessagingError("WhatsApp connection was not found.", 404);
    const [row] = await tx.insert(outboundMessages).values({ tenantId: input.tenantId, instanceId: input.instanceId, campaignId: input.campaignId, requestKey: input.requestKey, requestHash: hash, remoteJid, payload, messageText: payloadPreview(payload), consentConfirmedBy: input.userId }).returning();
    return row;
  });
}
export async function assertReplyAllowed(tenantId: string, instanceId: string, jid: string) {
  const optedOut = await db.query.blacklist.findFirst({ where: and(eq(blacklist.tenantId, tenantId), eq(blacklist.phoneNumber, jid)), orderBy: [desc(blacklist.createdAt)] });
  if (!optedOut) return;
  const inbound = await db.query.messages.findFirst({ where: and(eq(messages.tenantId, tenantId), eq(messages.instanceId, instanceId), eq(messages.remoteJid, jid), eq(messages.isFromMe, false)), orderBy: [desc(messages.createdAt)] });
  if (!inbound || inbound.createdAt <= optedOut.createdAt || isOptOut(inbound.messageText || "")) throw new MessagingError("This customer opted out. They must request a new conversation before you can reply.", 409);
}
export async function dispatchOutbound(id: string, tenantId: string) {
  const row = await db.transaction(async tx => {
    const [current] = await tx.select().from(outboundMessages).where(and(eq(outboundMessages.id, id), eq(outboundMessages.tenantId, tenantId))).for("update");
    if (!current) throw new MessagingError("Message request was not found.", 404);
    if (["sent", "delivered", "read"].includes(current.status)) return current;
    if (current.status !== "queued") throw new MessagingError(current.status === "uncertain" ? "Delivery is uncertain. Check message history before sending again." : current.status === "sending" ? "This message is already being sent." : current.lastError || "This message is not ready to send.", 409, current.id);
    const [claimed] = await tx.update(outboundMessages).set({ status: "sending", attempts: sql`${outboundMessages.attempts} + 1`, updatedAt: new Date() }).where(eq(outboundMessages.id, id)).returning();
    return claimed;
  });
  if (["sent", "delivered", "read"].includes(row.status)) return row;
  let attemptedSend = false;
  try {
    const instance = await db.query.whatsappInstances.findFirst({ where: and(eq(whatsappInstances.id, row.instanceId), eq(whatsappInstances.tenantId, tenantId)) });
    if (!instance || instance.status !== "connected") throw new EvolutionError(instance?.statusReason || "WhatsApp connection is not connected.", 409);
    const isGroup = row.remoteJid.endsWith("@g.us");
    if(row.requestKey.startsWith('agent:')||row.requestKey.startsWith('agent-reminder:')){
      const settings=await db.query.agentVoiceSettings.findFirst({where:and(eq(agentVoiceSettings.tenantId,tenantId),eq(agentVoiceSettings.instanceId,row.instanceId))});
      const {isHumanHandoverActive}=await import('./agent/human-handover');
      if(process.env.AGENT_RUNTIME_ENABLED!=='true'||!settings?.aiEnabled||!settings.activatedAt||await isHumanHandoverActive(tenantId,row.remoteJid,row.instanceId))throw new EvolutionError('Agent is disabled or a human has taken over.',409);
      if(!isGroup&&!settings.directRepliesEnabled)throw new EvolutionError('Direct AI replies are disabled.',409);
      if(isGroup&&!settings.allowedGroupJids.includes(row.remoteJid))throw new EvolutionError('Agent is not assigned to this group.',403);
      if(row.requestKey.startsWith('agent-reminder:')){const task=await db.query.agentTasks.findFirst({where:and(eq(agentTasks.id,row.requestKey.slice('agent-reminder:'.length)),eq(agentTasks.tenantId,tenantId),eq(agentTasks.instanceId,row.instanceId),eq(agentTasks.remoteJid,row.remoteJid))});if(!task||task.status!=='processing')throw new EvolutionError('Reminder is no longer active.',409);}
      if(!isGroup)await assertReplyAllowed(tenantId,row.instanceId,row.remoteJid);
    }

    let currentGroup:Awaited<ReturnType<typeof import("./group-service").groupDetails>>|undefined;
    if (isGroup) {
      if (process.env.GROUP_MESSAGING_ENABLED !== "true") throw new EvolutionError("Group messaging is disabled.", 409);
      // Revalidate membership and posting permissions immediately before sending.
      const { groupDetails } = await import("./group-service");
      const group = currentGroup = await groupDetails(tenantId, row.instanceId, row.remoteJid, false);
      const ownPhone = instance.phoneNumber?.replace(/\D/g, "");
      const ownMember = group.members.find(member => ownPhone && member.phone === `+${ownPhone}`);
      if (!ownMember) throw new EvolutionError("Group membership could not be verified for this account.", 409);
      if (group.announcementOnly && ownMember.role === "member" && (row.payload as OutboundPayload).type!=="reaction") throw new EvolutionError("Only group administrators can send to this group.", 403);
    }
    let payload=await resolveStoredPayload(tenantId,row.payload);
    let quoted:Parameters<typeof sendEvolutionPayload>[3];
    if(isGroup){
      if("mentioned" in payload&&payload.mentioned?.length){
        const group=currentGroup!;
        if(payload.mentioned.some(jid=>!group.members.some(member=>[member.id,member.phoneJid,member.lid].includes(jid))))throw new EvolutionError("A mentioned member is no longer in this group.",409);
      }
      const targetId=payload.type==="reaction"?payload.key.id:"replyTo" in payload?payload.replyTo:undefined;
      if(targetId){
        const target=await db.query.messages.findFirst({where:and(eq(messages.tenantId,tenantId),eq(messages.instanceId,row.instanceId),eq(messages.remoteJid,row.remoteJid),eq(messages.evolutionMessageId,targetId))});
        if(!target)throw new EvolutionError("The original group message was not found.",404);
        const participant=(target.payload as {sender?:{id?:string}}|null)?.sender?.id;
        if(!target.isFromMe&&!participant)throw new EvolutionError("The original sender could not be identified.",409);
        const key={id:targetId,remoteJid:row.remoteJid,fromMe:target.isFromMe,...(participant?{participant}:{})};
        if(payload.type==="reaction")payload={...payload,key};
        else {
          if(target.messageType!=="text")throw new EvolutionError("Quoted replies currently support text messages. Send a normal reply for this attachment.",400);
          quoted={key,message:{conversation:target.messageText||""}};
        }
      }
    }
    attemptedSend = true;
    const result = await sendEvolutionPayload(
      instance.evolutionInstanceId,
      row.remoteJid,
      payload,
      quoted,
      row.campaignId ? { delayMs: campaignTypingDelayMs(payload) } : undefined,
    );
    await db.update(outboundMessages).set({ evolutionMessageId: result.key.id, sentAt: new Date() }).where(eq(outboundMessages.id, id));
    if (!isGroup) await db.insert(contacts).values({ tenantId, instanceId: row.instanceId, remoteJid: row.remoteJid }).onConflictDoUpdate({ target: [contacts.tenantId, contacts.remoteJid], set: { remoteJid: row.remoteJid } });
    const storedPayload={...payload,...(quoted?{quoted:{id:quoted.key.id,participant:quoted.key.participant||null,text:quoted.message.conversation.slice(0,500),type:"text"}}:{}),...("mentioned" in payload?{mentions:payload.mentioned||[]}:{} )};
    const stored = await storeMessage({ tenantId, instanceId: row.instanceId, remoteJid: row.remoteJid, isFromMe: true, messageText: row.messageText, messageType: (row.payload as OutboundPayload).type, payload: storedPayload, evolutionMessageId: result.key.id, status: "sent" });
    // Receipt persistence uses the same message lock and cannot regress a newer acknowledgement.
    await storeReceipt(tenantId, row.instanceId, result.key.id, stored.status);
    await db.update(outboundMessages).set({ updatedAt: new Date(), lastError: null }).where(eq(outboundMessages.id, id));
    return (await db.query.outboundMessages.findFirst({ where: and(eq(outboundMessages.id, id), eq(outboundMessages.tenantId, tenantId)) }))!;
  } catch (cause) {
    const uncertain = !(cause instanceof EvolutionError) || cause.uncertain;
    const error = cause instanceof Error ? cause.message : "Sending failed.";
    if (attemptedSend) {
      const classification = classifySendFailure({
        upstreamStatus: cause instanceof EvolutionError ? cause.upstreamStatus : 500,
        message: error,
      });
      if (classification.action === "ban" || classification.action === "restrict" || classification.action === "disconnect") {
        await recordInstanceHealth(row.instanceId, tenantId, {
          status: classification.status,
          reason: classification.reason,
          restrictedUntil: classification.cooldownMs ? new Date(Date.now() + classification.cooldownMs) : null,
        }).catch(() => undefined);
      }
    }
    await db.update(outboundMessages).set({ status: sql`case when ${outboundMessages.status} in ('sent','delivered','read') then ${outboundMessages.status} else ${uncertain ? "uncertain" : "failed"} end`, lastError: error.slice(0,500), updatedAt: new Date() }).where(eq(outboundMessages.id, id));
    throw new MessagingError(uncertain ? "Delivery could not be confirmed. Check message history before retrying." : error, uncertain ? 504 : 422, id);
  }
}
