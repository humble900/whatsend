import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { db } from "@/db";
import { contacts, whatsappInstances } from "@/db/schema";
import {contactNameUpdate} from "@/lib/contact-name-update";
import { saveContactPhoto } from "@/lib/contact-photo";
import { eq } from "drizzle-orm";
import { eventItems, phoneJid, receiptStatus } from "@/lib/evolution-events";
import { receiveEvolutionMessage } from "@/lib/inbound-message";
import { storeReceipt } from "@/lib/store-message";
import { classifyDisconnectSignal } from "@/lib/instance-health";
import { recordInstanceHealth } from "@/lib/instance-health-service";

export async function POST(req: Request) {
  const expected = process.env.EVOLUTION_WEBHOOK_SECRET;
  if (!expected) return NextResponse.json({ error: "Webhook is not configured." }, { status: 503 });
  const supplied = req.headers.get("x-whatsend-webhook-secret") || "";
  if (Buffer.byteLength(supplied) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) return NextResponse.json({ error: "Unauthorized webhook." }, { status: 401 });
  try {
    const payload = await req.json();
    if (typeof payload.instance !== "string" || typeof payload.event !== "string") return NextResponse.json({ error: "Invalid webhook." }, { status: 400 });
    const instance = await db.query.whatsappInstances.findFirst({ where: eq(whatsappInstances.evolutionInstanceId, payload.instance) });
    if (!instance) return NextResponse.json({ ignored: "unknown_instance" });
    const event = payload.event.replace(/[.-]/g, "_").toUpperCase();
    if (event === "CONNECTION_UPDATE" || event === "LOGOUT_INSTANCE" || event === "REMOVE_INSTANCE") {
      const state = event === "LOGOUT_INSTANCE" || event === "REMOVE_INSTANCE" ? "close" : payload.data?.state;
      if (state === "open" || state === "close" || state === "connecting" || state === "refused") {
        const health = classifyDisconnectSignal({
          state,
          statusReason: event === "LOGOUT_INSTANCE" ? (payload.data?.statusReason ?? 401) : payload.data?.statusReason,
          disconnectionReasonCode: payload.data?.disconnectionReasonCode ?? payload.data?.lastDisconnect?.error?.output?.statusCode,
          disconnectionObject: payload.data?.disconnectionObject ?? payload.data?.lastDisconnect?.error,
          message: payload.data?.message,
        });
        const phoneNumber = payload.data?.wuid ? String(payload.data.wuid).split("@")[0].split(":")[0] : null;
        await recordInstanceHealth(instance.id, instance.tenantId, {
          status: health.status,
          reason: health.reason,
          restrictedUntil: health.cooldownMs ? new Date(Date.now() + health.cooldownMs) : null,
          phoneNumber,
        });
      }
    } else if (["MESSAGES_UPSERT", "SEND_MESSAGE"].includes(event)) {
      for (const msg of eventItems(payload.data)) await receiveEvolutionMessage(instance.tenantId, instance.id, msg,db,true);
    } else if (["MESSAGES_EDITED","SEND_MESSAGE_UPDATE"].includes(event)) {
      // Evolution 2.3.7 sends the bare protocol object for these events.
      for(const edit of eventItems(payload.data))await receiveEvolutionMessage(instance.tenantId,instance.id,{key:edit.key,message:{protocolMessage:edit}},db,false);
    } else if (event === "MESSAGES_UPDATE") {
      for (const update of eventItems(payload.data)) {
        if(update.update?.message || update.message)await receiveEvolutionMessage(instance.tenantId,instance.id,update,db,false);
        const status = receiptStatus(update); const id = update.key?.id || update.keyId;
        if (status && typeof id === "string") await storeReceipt(instance.tenantId, instance.id, id, status);
      }
    } else if (["CONTACTS_UPSERT", "CONTACTS_UPDATE"].includes(event)) {
      for (const contact of eventItems(payload.data)) {
        const jid = phoneJid({ remoteJid: contact.remoteJid || contact.id });
        if (!jid) continue;
        const pushName = contact.pushName || contact.notify;
        if(Object.prototype.hasOwnProperty.call(contact,"profilePicUrl"))await saveContactPhoto(instance.tenantId,instance.id,jid,contact.profilePicUrl);
        await db.insert(contacts).values({ tenantId: instance.tenantId, instanceId: instance.id, remoteJid: jid, pushName: typeof pushName === "string" ? pushName.slice(0,255) : null }).onConflictDoUpdate({ target: [contacts.tenantId, contacts.remoteJid], set: { remoteJid: jid, ...(typeof pushName === "string" ? { pushName: contactNameUpdate(pushName.slice(0,255)) } : {}) } });
      }
    }
    return NextResponse.json({ success: true });
  } catch { console.error("Evolution webhook persistence failed"); return NextResponse.json({ error: "Webhook could not be persisted. Retry the event." }, { status: 500 }); }
}
