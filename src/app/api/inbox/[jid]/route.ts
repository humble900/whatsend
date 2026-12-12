import {NextResponse} from 'next/server';
import {z} from 'zod';
import {db} from '@/db';
import {whatsappInstances, agentConversationState} from '@/db/schema';
import {and,eq} from 'drizzle-orm';
import {requireAuthAndTenant} from '@/lib/auth';
import {authenticationError} from '@/lib/api-error';
import {inboxHistory} from '@/lib/inbox-history';
import {pauseAgentForContact, resumeAgentForContact} from '@/lib/agent/human-handover';

export async function GET(req:Request,{params}:{params:Promise<{jid:string}>}){
  try{
    const {tenantId}=await requireAuthAndTenant(req.headers.get('Authorization'));
    const {jid}=await params;
    const instanceId=z.uuid().parse(new URL(req.url).searchParams.get('instanceId'));
    const instance=await db.query.whatsappInstances.findFirst({
      where:and(eq(whatsappInstances.id,instanceId),eq(whatsappInstances.tenantId,tenantId)),
      columns:{id:true}
    });
    if(!instance)return NextResponse.json({error:'Connection not found.'},{status:404});

    const contact=await db.query.agentConversationState.findFirst({
      where:and(eq(agentConversationState.tenantId,tenantId),eq(agentConversationState.instanceId,instanceId),eq(agentConversationState.remoteJid,jid)),
      columns:{pausedUntil:true}
    });

    return NextResponse.json({
      messages:await inboxHistory(tenantId,instanceId,jid),
      aiPausedUntil: contact?.pausedUntil ? contact.pausedUntil.toISOString() : null
    });
  }catch(error){
    return authenticationError(error)||NextResponse.json({error:'Could not load messages.'},{status:error instanceof z.ZodError?400:500});
  }
}

export async function POST(req:Request,{params}:{params:Promise<{jid:string}>}){
  try{
    const {tenantId}=await requireAuthAndTenant(req.headers.get('Authorization'));
    const {jid}=await params;
    const body=await req.json();
    const action = z.enum(["pause", "resume"]).parse(body.action);

    const instanceId=z.uuid().parse(body.instanceId);
    const owned=await db.query.whatsappInstances.findFirst({where:and(eq(whatsappInstances.id,instanceId),eq(whatsappInstances.tenantId,tenantId)),columns:{id:true}});
    if(!owned)return NextResponse.json({error:'Connection not found.'},{status:404});

    if (action === "pause") {
      const hours=z.number().min(0.25).max(720).parse(body.hours??24);
      await pauseAgentForContact(tenantId, instanceId, jid, hours, "Operator manually took over in Inbox");
      return NextResponse.json({ success: true, aiPausedUntil: new Date(Date.now() + hours * 3600 * 1000).toISOString() });
    } else {
      await resumeAgentForContact(tenantId, instanceId, jid);
      return NextResponse.json({ success: true, aiPausedUntil: null });
    }
  }catch(error){
    return authenticationError(error)||NextResponse.json({error:'Could not update AI status.'},{status:400});
  }
}

