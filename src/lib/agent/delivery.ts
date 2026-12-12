import {db} from '@/db';
import {outboundMessages} from '@/db/schema';
import {and,eq} from 'drizzle-orm';
import {createOutbound,dispatchOutbound,assertReplyAllowed} from '../outbound-service';
import type {OutboundPayload} from '../messaging-contracts';
export async function deliverAgentMessage(input:{tenantId:string;instanceId:string;remoteJid:string;requestKey:string;payload:OutboundPayload}){
 if(!input.remoteJid.endsWith('@g.us'))await assertReplyAllowed(input.tenantId,input.instanceId,input.remoteJid);
 // Reuse the first persisted payload on recovery; never generate a second delivery.
 const existing=await db.query.outboundMessages.findFirst({where:and(eq(outboundMessages.tenantId,input.tenantId),eq(outboundMessages.requestKey,input.requestKey))});
 if(existing&&(existing.instanceId!==input.instanceId||existing.remoteJid!==input.remoteJid))throw Error('Agent delivery scope mismatch');
 const row=existing||await createOutbound({...input,destination:input.remoteJid.endsWith('@g.us')?{kind:'group',groupJid:input.remoteJid}:{kind:'direct',phone:input.remoteJid.split('@')[0]}});
 if(['failed','uncertain','sending'].includes(row.status))throw Error('Agent delivery requires reconciliation');
 return dispatchOutbound(row.id,input.tenantId);
}
