import { NextResponse } from "next/server";
import { requireAuthAndTenant } from "@/lib/account-auth";
import { db } from "@/db";
import { agentVoiceSettings, whatsappInstances, agentTasks, contactMemories, agentActivityLogs,agentInboxJobs,whatsappGroups } from "@/db/schema";
import { and, eq, desc,inArray,sql,ne } from "drizzle-orm";
import { z } from "zod";

const updateSettingsSchema = z.object({
  instanceId: z.string().uuid(),
  aiEnabled: z.boolean().optional(),
  voiceEnabled: z.boolean().optional(),
  directRepliesEnabled:z.boolean().optional(),
  dailyReplyLimit:z.number().int().min(1).max(10000).optional(),
  knowledgeText:z.string().max(20000).optional(),
  systemPrompt: z.string().max(4000).optional(),
  voiceId: z.enum(["alloy", "echo", "fable", "onyx", "nova", "shimmer"]).optional(),
  allowedGroupJids:z.array(z.string().regex(/^\d+(?:-\d+)?@g\.us$/)).max(1000).optional(),
  voiceMode:z.enum(["adaptive","text","voice"]).optional(),
  ttsProvider: z.enum(["openai"]).optional(),
  sttProvider: z.enum(["groq", "openai"]).optional(),
  dualReplyTextAndVoice: z.boolean().optional(),
  autoTranscribeIncomingVoice: z.boolean().optional(),
});

export async function GET(req: Request) {
  try {
    const auth = await requireAuthAndTenant(req.headers.get("authorization"));
    if(auth.role!=="admin")return NextResponse.json({error:"Workspace administrator access required."},{status:403});
    const { searchParams } = new URL(req.url);
    const instanceId = searchParams.get("instanceId");

    // Get all connected instances for this tenant
    const instances = await db.query.whatsappInstances.findMany({
      where: eq(whatsappInstances.tenantId, auth.tenantId),
      columns: { id: true, name: true, phoneNumber: true, status: true },
    });

    const targetInstanceId = instanceId || instances[0]?.id;

    let settings:any = null;
    let tasks: any[] = [];
    let memories: any[] = [];
    let activityLogs: any[] = [];

    if(targetInstanceId&&!instances.some(instance=>instance.id===targetInstanceId))return NextResponse.json({error:"Account not found"},{status:404});
    if (targetInstanceId) {
      settings = await db.query.agentVoiceSettings.findFirst({
        where: and(
          eq(agentVoiceSettings.tenantId, auth.tenantId),
          eq(agentVoiceSettings.instanceId, targetInstanceId)
        ),
      });

      if(!settings)settings={aiEnabled:false,voiceEnabled:true,activatedAt:null,voiceId:'alloy',ttsProvider:'openai',sttProvider:'groq',directRepliesEnabled:false,dailyReplyLimit:200,knowledgeText:'',voiceMode:'adaptive',allowedGroupJids:[],systemPrompt:'You are a helpful AI assistant for this business. Be concise and do not invent business information.',dualReplyTextAndVoice:false,autoTranscribeIncomingVoice:true};
      else if(!settings.activatedAt)settings={...settings,aiEnabled:false};

      tasks = await db.query.agentTasks.findMany({
        where: and(
          eq(agentTasks.tenantId, auth.tenantId),
          eq(agentTasks.instanceId, targetInstanceId)
        ),
        orderBy: [desc(agentTasks.createdAt)],
        limit: 20,
      });

      memories = await db.query.contactMemories.findMany({
        where: eq(contactMemories.tenantId, auth.tenantId),
        orderBy: [desc(contactMemories.updatedAt)],
        limit: 30,
      });

      activityLogs = await db.query.agentActivityLogs.findMany({
        where: and(
          eq(agentActivityLogs.tenantId, auth.tenantId),
          eq(agentActivityLogs.instanceId, targetInstanceId)
        ),
        orderBy: [desc(agentActivityLogs.createdAt)],
        limit: 40,
      });
    }

    const jobs=targetInstanceId?await db.select({status:agentInboxJobs.status,count:sql<number>`count(*)::int`}).from(agentInboxJobs).where(and(eq(agentInboxJobs.tenantId,auth.tenantId),eq(agentInboxJobs.instanceId,targetInstanceId),sql`${agentInboxJobs.createdAt} >= now()-interval '24 hours'`)).groupBy(agentInboxJobs.status):[];
    return NextResponse.json({
      jobs,
      instances,
      settings,
      tasks,
      memories,
      activityLogs: activityLogs || [],
      capabilities:{runtimeEnabled:process.env.AGENT_RUNTIME_ENABLED==='true',textConfigured:!!(process.env.OPENAI_API_KEY||process.env.GROQ_API_KEY),voiceConfigured:!!process.env.OPENAI_API_KEY},
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: error.message || "Failed to load agent settings" },
      { status: error instanceof z.ZodError?400:error.status || 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const auth = await requireAuthAndTenant(req.headers.get("authorization"));
    if(auth.role!=="admin")return NextResponse.json({error:"Workspace administrator access required."},{status:403});
    const body = await req.json();
    const data = updateSettingsSchema.parse(body);

    const instance = await db.query.whatsappInstances.findFirst({
      where: and(
        eq(whatsappInstances.id, data.instanceId),
        eq(whatsappInstances.tenantId, auth.tenantId)
      ),
    });

    if (!instance) {
      return NextResponse.json({ error: "Instance not found" }, { status: 404 });
    }

    if(data.allowedGroupJids?.length){const known=await db.query.whatsappGroups.findMany({where:and(eq(whatsappGroups.tenantId,auth.tenantId),eq(whatsappGroups.instanceId,data.instanceId),inArray(whatsappGroups.remoteJid,data.allowedGroupJids)),columns:{remoteJid:true}});if(new Set(known.map(group=>group.remoteJid)).size!==new Set(data.allowedGroupJids).size)return NextResponse.json({error:"Select groups belonging to this WhatsApp account."},{status:400});}
    if(data.aiEnabled&&!(process.env.OPENAI_API_KEY||process.env.GROQ_API_KEY))return NextResponse.json({error:"Configure an AI provider before enabling the agent."},{status:409});
    if(data.aiEnabled&&process.env.AGENT_RUNTIME_ENABLED!=='true')return NextResponse.json({error:"The AI worker has not been enabled by the platform administrator."},{status:409});
    const updated=await db.transaction(async tx=>{
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`agent-settings:${auth.tenantId}`}))`);
      if(data.allowedGroupJids?.length){
        const conflict=await tx.query.agentVoiceSettings.findFirst({where:and(eq(agentVoiceSettings.tenantId,auth.tenantId),ne(agentVoiceSettings.instanceId,data.instanceId),sql`${agentVoiceSettings.allowedGroupJids} ?| array[${sql.join(data.allowedGroupJids.map(jid=>sql`${jid}`),sql`, `)}]`)});
        if(conflict)throw Object.assign(new Error('A selected group already has an agent sender. Remove it from the other account first.'),{status:409});
      }
      const [saved]=await tx.insert(agentVoiceSettings)
      .values({
        tenantId: auth.tenantId,
        instanceId: data.instanceId,
        ...(data.aiEnabled?{activatedAt:new Date()}:{}),
        ...(data.allowedGroupJids?{allowedGroupJids:data.allowedGroupJids}:{}),
        ...(data.directRepliesEnabled!==undefined?{directRepliesEnabled:data.directRepliesEnabled}:{}),
        ...(data.dailyReplyLimit!==undefined?{dailyReplyLimit:data.dailyReplyLimit}:{}),
        ...(data.knowledgeText!==undefined?{knowledgeText:data.knowledgeText}:{}),
        ...(data.voiceMode?{voiceMode:data.voiceMode}:{}),
        ...(data.aiEnabled !== undefined ? { aiEnabled: data.aiEnabled } : {}),
        ...(data.voiceEnabled !== undefined ? { voiceEnabled: data.voiceEnabled } : {}),
        ...(data.systemPrompt !== undefined ? { systemPrompt: data.systemPrompt } : {}),
        ...(data.voiceId ? { voiceId: data.voiceId } : {}),
        ...(data.ttsProvider ? { ttsProvider: data.ttsProvider } : {}),
        ...(data.sttProvider ? { sttProvider: data.sttProvider } : {}),
        ...(data.dualReplyTextAndVoice !== undefined ? { dualReplyTextAndVoice: data.dualReplyTextAndVoice } : {}),
        ...(data.autoTranscribeIncomingVoice !== undefined ? { autoTranscribeIncomingVoice: data.autoTranscribeIncomingVoice } : {}),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [agentVoiceSettings.tenantId, agentVoiceSettings.instanceId],
        set: {
          ...(data.aiEnabled?{activatedAt:new Date()}:{}),
        ...(data.allowedGroupJids?{allowedGroupJids:data.allowedGroupJids}:{}),
        ...(data.directRepliesEnabled!==undefined?{directRepliesEnabled:data.directRepliesEnabled}:{}),
        ...(data.dailyReplyLimit!==undefined?{dailyReplyLimit:data.dailyReplyLimit}:{}),
        ...(data.knowledgeText!==undefined?{knowledgeText:data.knowledgeText}:{}),
        ...(data.voiceMode?{voiceMode:data.voiceMode}:{}),
        ...(data.aiEnabled !== undefined ? { aiEnabled: data.aiEnabled } : {}),
          ...(data.voiceEnabled !== undefined ? { voiceEnabled: data.voiceEnabled } : {}),
          ...(data.systemPrompt !== undefined ? { systemPrompt: data.systemPrompt } : {}),
          ...(data.voiceId ? { voiceId: data.voiceId } : {}),
          ...(data.ttsProvider ? { ttsProvider: data.ttsProvider } : {}),
          ...(data.sttProvider ? { sttProvider: data.sttProvider } : {}),
          ...(data.dualReplyTextAndVoice !== undefined ? { dualReplyTextAndVoice: data.dualReplyTextAndVoice } : {}),
          ...(data.autoTranscribeIncomingVoice !== undefined ? { autoTranscribeIncomingVoice: data.autoTranscribeIncomingVoice } : {}),
          updatedAt: new Date(),
        },
      })
      .returning();
      return saved;
    });
    return NextResponse.json({ success: true, settings: updated });
  } catch (error: any) {
    return NextResponse.json(
      { error: error.message || "Failed to update agent settings" },
      { status: error instanceof z.ZodError?400:error.status || 500 }
    );
  }
}

export async function PATCH(req:Request){
 try{
  const auth=await requireAuthAndTenant(req.headers.get('authorization'));
  if(auth.role!=='admin')return NextResponse.json({error:'Administrator access required'},{status:403});
  const input=z.object({action:z.enum(['cancel_reminder','forget_memory']),id:z.string().uuid()}).strict().parse(await req.json());
  if(input.action==='cancel_reminder'){
   const [cancelled]=await db.update(agentTasks).set({status:'cancelled',updatedAt:new Date()}).where(and(eq(agentTasks.tenantId,auth.tenantId),eq(agentTasks.id,input.id),eq(agentTasks.status,'pending'))).returning({id:agentTasks.id});
   if(!cancelled)return NextResponse.json({error:'Reminder is no longer pending.'},{status:409});
  }else{
   await db.delete(contactMemories).where(and(eq(contactMemories.tenantId,auth.tenantId),eq(contactMemories.id,input.id)));
  }
  return NextResponse.json({success:true});
 }catch(error:any){return NextResponse.json({error:error instanceof z.ZodError?'Invalid request.':error.message||'Operation failed'},{status:error instanceof z.ZodError?400:error.status||500});}
}
