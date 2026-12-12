import {NextResponse} from 'next/server';
import {z} from 'zod';
import {db} from '@/db';
import {whatsappInstances,agentVoiceSettings,agentInboxJobs} from '@/db/schema';
import {and,eq,sql} from 'drizzle-orm';
import {requireAuthAndTenant} from '@/lib/account-auth';
import {processAgentConversation} from '@/lib/agent/agent-core';
import {synthesizeVoiceNote} from '@/lib/voice/tts-service';
export const maxDuration=120;
export async function POST(req:Request){
 let jobId:string|undefined;
 try{
  const auth=await requireAuthAndTenant(req.headers.get('authorization'));
  if(auth.role!=='admin')return NextResponse.json({error:'Administrator access required.'},{status:403});
  const input=z.object({instanceId:z.string().uuid(),requestId:z.string().uuid(),text:z.string().trim().min(1).max(2000),voice:z.boolean().default(false)}).strict().parse(await req.json());
  const account=await db.query.whatsappInstances.findFirst({where:and(eq(whatsappInstances.tenantId,auth.tenantId),eq(whatsappInstances.id,input.instanceId)),columns:{id:true}});
  if(!account)return NextResponse.json({error:'Account not found.'},{status:404});
  if(!process.env.OPENAI_API_KEY&&!process.env.GROQ_API_KEY)return NextResponse.json({error:'Configure an AI provider first.'},{status:409});
  if(input.voice&&!process.env.OPENAI_API_KEY)return NextResponse.json({error:'Voice preview requires OpenAI.'},{status:409});
  const settings=await db.query.agentVoiceSettings.findFirst({where:and(eq(agentVoiceSettings.tenantId,auth.tenantId),eq(agentVoiceSettings.instanceId,input.instanceId))});
  jobId=await db.transaction(async tx=>{
   await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`agent-preview:${auth.tenantId}:${input.instanceId}`}))`);
   const [recent]=await tx.select({count:sql<number>`count(*)::int`}).from(agentInboxJobs).where(and(eq(agentInboxJobs.tenantId,auth.tenantId),eq(agentInboxJobs.instanceId,input.instanceId),sql`${agentInboxJobs.createdAt}>now()-interval '24 hours'`));
   if(recent.count>=(settings?.dailyReplyLimit||200))throw Object.assign(Error('Daily AI processing limit reached.'),{status:429});
   const [active]=await tx.select({count:sql<number>`count(*)::int`}).from(agentInboxJobs).where(and(eq(agentInboxJobs.tenantId,auth.tenantId),eq(agentInboxJobs.instanceId,input.instanceId),eq(agentInboxJobs.remoteJid,'preview'),sql`${agentInboxJobs.createdAt}>now()-interval '10 seconds'`));
   if(active.count)throw Object.assign(Error('Wait a few seconds before another preview.'),{status:429});
   const [job]=await tx.insert(agentInboxJobs).values({tenantId:auth.tenantId,instanceId:input.instanceId,remoteJid:'preview',sourceId:input.requestId,status:'preview_processing',attempts:1,context:{}}).onConflictDoNothing().returning({id:agentInboxJobs.id});
   if(!job)throw Object.assign(Error('This preview request was already submitted.'),{status:409});
   return job.id;
  });
  const result=await processAgentConversation({preview:true,tenantId:auth.tenantId,instanceId:input.instanceId,remoteJid:'preview',userMessage:input.text,isAudio:false,allowReminders:false,sourceId:input.requestId,systemPrompt:settings?.systemPrompt,knowledgeText:settings?.knowledgeText,voiceEnabled:input.voice,voiceMode:input.voice?'voice':'text'});
  const audio=input.voice?await synthesizeVoiceNote(result.spokenText,{voiceId:settings?.voiceId}):null;
  await db.update(agentInboxJobs).set({status:'preview_completed',updatedAt:new Date()}).where(eq(agentInboxJobs.id,jobId));
  return NextResponse.json({text:result.textResponse,audio:audio?.dataUri||null});
 }catch(error:any){
  if(jobId)await db.update(agentInboxJobs).set({status:'preview_failed',lastError:'Preview failed; inspect provider configuration.',updatedAt:new Date()}).where(eq(agentInboxJobs.id,jobId)).catch(()=>undefined);
  return NextResponse.json({error:error instanceof z.ZodError?'Invalid preview request.':error.status?error.message:'Preview failed. Check provider configuration and try again.'},{status:error instanceof z.ZodError?400:error.status||502});
 }
}
