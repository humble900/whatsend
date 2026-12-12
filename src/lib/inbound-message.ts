import { normalizeIncomingMessage } from "./evolution-message-content";
import { isGroupInboxEnabled } from "./group-features";
import { db } from "@/db";
import { blacklist, contacts } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { storeMessage } from "./store-message";
import { conversationJid } from "./evolution-events";
import { groupMemberIdentity } from "./group-contracts";
import { isOptOut } from "./messaging-contracts";
import {contactNameUpdate} from "./contact-name-update";
import { incomingMessageContext } from "./message-context";

export async function receiveEvolutionMessage(tenantId: string, instanceId: string, msg: any, database: Pick<typeof db,"insert"|"query"|"transaction"> = db, agentEligible=false) {
  const normalized=normalizeIncomingMessage(msg);if(!normalized)return;
  msg=normalized.message;
  const jid = conversationJid(msg.key);
  if (!jid || typeof msg.key?.id !== "string" || !msg.message) return;
  const isGroup = jid.endsWith("@g.us");
  if (isGroup && !isGroupInboxEnabled()) return;
  const sender = isGroup ? groupMemberIdentity({ participant: msg.key.participant || msg.participant, participantAlt: msg.key.participantAlt, pushName: msg.pushName }) : null;
  // Preserve the message even if the provider omits speaker metadata. The UI
  // shows an unresolved member; future agent authorization must fail closed.
  let content = msg.message;
  for (let depth = 0; depth < 5; depth++) {
    const nested = content.ephemeralMessage?.message || content.viewOnceMessage?.message || content.viewOnceMessageV2?.message || content.documentWithCaptionMessage?.message;
    if (!nested) break; content = nested;
  }
  const poll = content.pollCreationMessage || content.pollCreationMessageV2 || content.pollCreationMessageV3;
  const type = content.imageMessage ? "image" : content.videoMessage || content.ptvMessage ? "video" : content.audioMessage ? "audio" : content.documentMessage ? "document" : content.stickerMessage ? "sticker" : content.reactionMessage ? "reaction" : content.locationMessage ? "location" : content.contactMessage || content.contactsArrayMessage ? "contacts" : poll ? "poll" : "text";
  const text = content.conversation || content.extendedTextMessage?.text || content.imageMessage?.caption || content.videoMessage?.caption || content.documentMessage?.caption || content.buttonsResponseMessage?.selectedDisplayText || content.listResponseMessage?.title || content.templateButtonReplyMessage?.selectedDisplayText || poll?.name || content.contactMessage?.displayName || (content.locationMessage ? `${content.locationMessage.name || "Location"}\n${content.locationMessage.address || ""}\n${content.locationMessage.degreesLatitude}, ${content.locationMessage.degreesLongitude}` : type === "reaction" ? content.reactionMessage.text : type !== "text" ? `[${type}]` : "[Unsupported message]");
  if (typeof text !== "string" || text === "[Unsupported message]") return;
  // On outgoing messages pushName names the sender, not the customer.
  const pushName = !msg.key.fromMe && typeof msg.pushName === "string" ? msg.pushName.slice(0, 255) : undefined;
  if (!isGroup) await database.insert(contacts).values({ tenantId, instanceId, remoteJid: jid, pushName }).onConflictDoUpdate({ target: [contacts.tenantId, contacts.remoteJid], set: { remoteJid: jid, ...(pushName ? { pushName:contactNameUpdate(pushName) } : {}) } });
  const timestamp = Number(msg.messageTimestamp);
  const createdAt = Number.isFinite(timestamp) && timestamp > 0 && timestamp < Date.now() / 1000 + 300 ? new Date(timestamp * 1000) : new Date();
  await storeMessage({ tenantId, instanceId, remoteJid: jid, isFromMe: msg.key.fromMe === true, messageText: text, messageType: type, payload: { type, text, ...incomingMessageContext(content), ...(normalized.editedAt ? {editedAt:normalized.editedAt} : {}), ...(sender ? { sender } : {}), ...(content.reactionMessage ? {key:content.reactionMessage.key,reaction:content.reactionMessage.text||'',actor:msg.key.participant||jid} : {}), ...(content.documentMessage?.fileName ? { fileName: content.documentMessage.fileName } : {}) }, evolutionMessageId: msg.key.id, status: msg.key.fromMe ? "sent" : "received", createdAt }, database);
  if (!isGroup && !msg.key.fromMe && isOptOut(text)) {
    const existing = await database.query.blacklist.findFirst({ where: and(eq(blacklist.tenantId, tenantId), eq(blacklist.phoneNumber, jid)) });
    if (!existing) await database.insert(blacklist).values({ tenantId, phoneNumber: jid, reason: "Recipient opted out via WhatsApp" });
  } else if (!msg.key.fromMe && !normalized.editedAt) {
    // Persist before acknowledging the webhook. A worker owns execution/recovery.
    if(database===db&&agentEligible&&createdAt.getTime()>Date.now()-300000){const {enqueueInboundAgent}=await import('./agent/inbox-jobs');await enqueueInboundAgent({tenantId,instanceId,remoteJid:jid,rawMsg:msg,messageType:type,messageText:text});}

  }
}


