import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuthAndTenant } from "@/lib/auth";
import { authenticationError } from "@/lib/api-error";
import { db } from "@/db";
import { whatsappInstances } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { findEvolutionMessages } from "@/lib/evolution";
import { receiveEvolutionMessage } from "@/lib/inbound-message";
import { storeReceipt } from "@/lib/store-message";
import { receiptStatus, conversationJid } from "@/lib/evolution-events";
import { historySyncDestinationSchema } from "@/lib/messaging-contracts";

import {groupDetails} from "@/lib/group-service";
import {isGroupInboxEnabled} from "@/lib/group-features";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { tenantId } = await requireAuthAndTenant(req.headers.get("Authorization"));
    const { id } = await params; z.uuid().parse(id);
    const destination = historySyncDestinationSchema.parse(await req.json());
    const jid="groupJid" in destination?destination.groupJid:`${destination.phone}@s.whatsapp.net`;
    const instance = await db.query.whatsappInstances.findFirst({ where: and(eq(whatsappInstances.id, id), eq(whatsappInstances.tenantId, tenantId)) });
    if (!instance) return NextResponse.json({ error: "Connection not found." }, { status: 404 });
    if(jid.endsWith("@g.us")){
      if(!isGroupInboxEnabled())return NextResponse.json({error:"Group inbox is disabled."},{status:409});
      const group=await groupDetails(tenantId,id,jid,false),ownPhone=instance.phoneNumber?.replace(/\D/g,"");
      if(!ownPhone||!group.members.some(member=>member.phone===`+${ownPhone}`))return NextResponse.json({error:"Group membership could not be verified."},{status:403});
    }
    const records = (await findEvolutionMessages(instance.evolutionInstanceId, jid, 100)).filter((message:{key?:unknown})=>conversationJid(message.key)===jid);
    // Keep the provider read bounded, then persist in small batches so a 100-message
    // recovery does not require hundreds of sequential remote database round trips.
    for(let offset=0;offset<records.length;offset+=4){
      await Promise.all(records.slice(offset,offset+4).map(async (message:{key?:{fromMe?:boolean;id?:string}})=>{
        await receiveEvolutionMessage(tenantId,id,message);
        const status=receiptStatus(message);
        if(message.key?.fromMe&&status&&message.key.id)await storeReceipt(tenantId,id,message.key.id,status);
      }));
    }
    return NextResponse.json({ synced: records.length, limit: 100 });
  } catch (error) {
    const auth = authenticationError(error); if (auth) return auth;
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message }, { status: 400 });
    return NextResponse.json({ error: "WhatsApp history could not be synchronized. Existing messages have been kept." }, { status: 502 });
  }
}
