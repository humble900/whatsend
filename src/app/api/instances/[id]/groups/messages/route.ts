import {pauseAgentForContact} from "@/lib/agent/human-handover";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuthAndTenant } from "@/lib/auth";
import { authenticationError } from "@/lib/api-error";
import { groupJidSchema } from "@/lib/group-contracts";
import { outboundPayloadSchema } from "@/lib/messaging-contracts";
import { createOutbound, dispatchOutbound, MessagingError } from "@/lib/outbound-service";

const inputSchema = z.object({ requestId: z.uuid(), groupJid: groupJidSchema, payload: outboundPayloadSchema });
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { tenantId, userId } = await requireAuthAndTenant(req.headers.get("Authorization"));
    const instanceId = z.uuid().parse((await params).id);
    const input = inputSchema.parse(await req.json());
    if (!["text", "media", "audio", "sticker", "reaction", "poll", "location", "contacts"].includes(input.payload.type)) return NextResponse.json({ error: "This group message type is not yet supported." }, { status: 400 });
    if(input.payload.type==="reaction"&&input.payload.key.remoteJid!==input.groupJid)return NextResponse.json({error:"Reaction must target this group."},{status:400});
    const row = await createOutbound({ tenantId, userId, instanceId, requestKey: `group-${input.requestId}`, destination: { kind: "group", groupJid: input.groupJid }, payload: input.payload });
    if(input.payload.type!=="reaction")await pauseAgentForContact(tenantId,instanceId,input.groupJid,24,"Human operator replied in group");
    const sent = await dispatchOutbound(row.id, tenantId);
    if (sent.status === "failed") throw new MessagingError("WhatsApp reported that delivery failed.", 422, sent.id);
    return NextResponse.json({ success: true, outboundId: sent.id, messageId: sent.evolutionMessageId, status: sent.status });
  } catch (error) {
    return authenticationError(error) || NextResponse.json({ error: error instanceof z.ZodError ? "Invalid group message." : error instanceof MessagingError ? error.message : "Group message could not be sent. Check history before retrying.", ...(error instanceof MessagingError ? { outboundId: error.outboundId } : {}) }, { status: error instanceof z.ZodError ? 400 : error instanceof MessagingError ? error.status : 500 });
  }
}
