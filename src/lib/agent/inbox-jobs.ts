import {db} from '@/db';
import {agentInboxJobs,agentVoiceSettings} from '@/db/schema';
import {and,eq,sql} from 'drizzle-orm';
import type {InboundAgentContext} from './inbound-agent-dispatcher';
export async function enqueueInboundAgent(ctx:InboundAgentContext){
 const settings=await db.query.agentVoiceSettings.findFirst({where:and(eq(agentVoiceSettings.tenantId,ctx.tenantId),eq(agentVoiceSettings.instanceId,ctx.instanceId))});
 if(!settings?.aiEnabled||!settings.activatedAt)return;
 if(ctx.remoteJid.endsWith('@g.us')?!settings.allowedGroupJids.includes(ctx.remoteJid):!settings.directRepliesEnabled)return;
 const sourceId=ctx.rawMsg.key?.id;if(typeof sourceId!=='string')return;
 const rawMsg={...ctx.rawMsg};delete rawMsg.base64;
 const context={...ctx,rawMsg};if(JSON.stringify(context).length>200000)return;
 await db.insert(agentInboxJobs).values({tenantId:ctx.tenantId,instanceId:ctx.instanceId,remoteJid:ctx.remoteJid,sourceId,context}).onConflictDoNothing();
}
let busy=false;
export async function pumpAgentInbox(){
 if(busy||process.env.AGENT_RUNTIME_ENABLED!=='true')return;busy=true;
 try{
  await Promise.all(Array.from({length:4},async()=>{
  for(let n=0;n<4;n++){
   const job=await db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('agent-inbox-claim'))`);
    await tx.execute(sql`update agent_inbox_jobs set status=case when attempts>=3 then 'failed' else 'pending' end,lease_until=null where status='processing' and lease_until<now()`);
    const rows=await tx.execute(sql`select * from agent_inbox_jobs j where j.status='pending' and j.attempts<3 and not exists(select 1 from agent_inbox_jobs active where active.tenant_id=j.tenant_id and active.instance_id=j.instance_id and active.remote_jid=j.remote_jid and active.status='processing') order by created_at limit 1 for update skip locked`);
    const row=rows[0];if(!row)return null;
    return (await tx.update(agentInboxJobs).set({status:'processing',attempts:sql`${agentInboxJobs.attempts}+1`,leaseUntil:new Date(Date.now()+300000),updatedAt:new Date()}).where(eq(agentInboxJobs.id,String(row.id))).returning())[0];
   });
   if(!job)break;
   const settings=await db.query.agentVoiceSettings.findFirst({where:and(eq(agentVoiceSettings.tenantId,job.tenantId),eq(agentVoiceSettings.instanceId,job.instanceId))});
   const [usage]=await db.select({count:sql<number>`coalesce(sum(${agentInboxJobs.attempts}),0)::int`}).from(agentInboxJobs).where(and(eq(agentInboxJobs.tenantId,job.tenantId),eq(agentInboxJobs.instanceId,job.instanceId),sql`${agentInboxJobs.createdAt} >= date_trunc('day',now())`));
   if(!settings||usage.count>settings.dailyReplyLimit||job.createdAt.getTime()<Date.now()-1800000){await db.update(agentInboxJobs).set({status:'skipped',leaseUntil:null,lastError:'Daily limit reached or conversation event expired.',updatedAt:new Date()}).where(eq(agentInboxJobs.id,job.id));continue;}
   try{
    const {handleInboundAgent}=await import('./inbound-agent-dispatcher');
    const skipped=await handleInboundAgent(job.context as InboundAgentContext);
    await db.update(agentInboxJobs).set({status:skipped?'skipped':'completed',lastError:skipped||null,leaseUntil:null,updatedAt:new Date()}).where(eq(agentInboxJobs.id,job.id));
   }catch{
    await db.update(agentInboxJobs).set({status:job.attempts>=3?'failed':'pending',leaseUntil:null,lastError:'Agent processing failed; review configuration and delivery status.',updatedAt:new Date()}).where(eq(agentInboxJobs.id,job.id));
   }
  }
  }));
 }finally{busy=false;}
}
