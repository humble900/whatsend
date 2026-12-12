import {db} from '@/db';
import {agentConversationState,whatsappInstances} from '@/db/schema';
import {and,eq} from 'drizzle-orm';
export async function isHumanHandoverActive(tenantId:string,remoteJid:string,instanceId?:string):Promise<boolean>{
 if(!instanceId)return true;
 const row=await db.query.agentConversationState.findFirst({where:and(eq(agentConversationState.tenantId,tenantId),eq(agentConversationState.instanceId,instanceId),eq(agentConversationState.remoteJid,remoteJid))});
 return !!row?.pausedUntil&&row.pausedUntil>new Date();
}
async function setPause(tenantId:string,instanceId:string,remoteJid:string,pausedUntil:Date|null){
 const account=await db.query.whatsappInstances.findFirst({where:and(eq(whatsappInstances.tenantId,tenantId),eq(whatsappInstances.id,instanceId)),columns:{id:true}});
 if(!account)throw Error('Account not found');
 await db.insert(agentConversationState).values({tenantId,instanceId,remoteJid,pausedUntil}).onConflictDoUpdate({target:[agentConversationState.tenantId,agentConversationState.instanceId,agentConversationState.remoteJid],set:{pausedUntil,updatedAt:new Date()}});
}
export async function pauseAgentForContact(tenantId:string,instanceId:string,remoteJid:string,durationHours=24,reason='Human takeover'){
 if(!Number.isFinite(durationHours)||durationHours<0.25||durationHours>720)throw Error('Invalid handover duration');
 await setPause(tenantId,instanceId,remoteJid,new Date(Date.now()+durationHours*3600000));
}
export async function resumeAgentForContact(tenantId:string,instanceId:string,remoteJid:string){await setPause(tenantId,instanceId,remoteJid,null);}
export function isHumanHandoffRequested(text: string): boolean {
  if (!text) return false;
  const normalized = text.toLowerCase().trim();
  const patterns = [
    /\b(talk|speak)\s+(?:to|with)\s+(?:a\s+)?(human|person|agent|representative|someone|manager|support)\b/i,
    /\b(real\s+person|human\s+agent|human\s+support|someone\s+real)\b/i,
    /\b(transfer\s+me|connect\s+me\s+to)\b/i,
    /\b(stop\s+bot|pause\s+ai|disable\s+bot)\b/i,
  ];

  return patterns.some((p) => p.test(normalized));
}
