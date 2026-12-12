import {unwrapMessage,messageContext} from "../evolution-message-content";
import {db} from '@/db';
import {agentVoiceSettings,whatsappInstances,messages} from '@/db/schema';
import {and,eq,desc} from 'drizzle-orm';
import {getEvolutionMediaBase64} from '@/lib/evolution';
import {transcribeAudio} from '@/lib/voice/stt-service';
import {synthesizeVoiceNote} from '@/lib/voice/tts-service';
import {processAgentConversation} from './agent-core';
import {isHumanHandoverActive,pauseAgentForContact,isHumanHandoffRequested} from './human-handover';
import {shouldParticipateInGroup} from './group-participation';
import {groupMemberIdentity} from '../group-contracts';
import {deliverAgentMessage} from './delivery';
import {logAgentActivity} from './activity-logger';
import type {OutboundPayload} from '../messaging-contracts';
export interface InboundAgentContext {tenantId:string;instanceId:string;remoteJid:string;rawMsg:any;messageType:string;messageText:string}
export async function handleInboundAgent(ctx:InboundAgentContext):Promise<string|void>{
 if(process.env.AGENT_RUNTIME_ENABLED!=='true')return 'AI runtime is disabled';
 const {tenantId,instanceId,remoteJid,rawMsg,messageType,messageText}=ctx;
 if(rawMsg.key?.fromMe||!rawMsg.key?.id||!['text','audio','image','video','document'].includes(messageType))return 'Unsupported event or own message';
 const [instance,settings]=await Promise.all([
 db.query.whatsappInstances.findFirst({where:and(eq(whatsappInstances.id,instanceId),eq(whatsappInstances.tenantId,tenantId))}),
 db.query.agentVoiceSettings.findFirst({where:and(eq(agentVoiceSettings.tenantId,tenantId),eq(agentVoiceSettings.instanceId,instanceId))})]);
 if(!instance||instance.status!=='connected'||!settings?.aiEnabled||!settings.activatedAt)return 'Account is disconnected or AI is not activated';
 if(!process.env.OPENAI_API_KEY&&!process.env.GROQ_API_KEY)throw Error('AI provider is not configured');
 const isGroup=remoteJid.endsWith('@g.us');
 if(!isGroup&&!settings.directRepliesEnabled)return 'Direct AI replies are disabled';
 const content={...unwrapMessage(rawMsg.message),...(rawMsg.contextInfo?{contextInfo:rawMsg.contextInfo}:{})};
 const speaker=isGroup?groupMemberIdentity({participant:rawMsg.key.participant,participantAlt:rawMsg.key.participantAlt}):null;
 if(isGroup&&(!speaker||!settings.allowedGroupJids.includes(remoteJid)))return 'Group is not enabled or sender identity is unavailable';
 if(await isHumanHandoverActive(tenantId,remoteJid,instanceId))return 'AI is paused for human takeover';
 let prompt=messageText;
 const isAudio=messageType==='audio';
 if(isAudio){
  if(!settings.autoTranscribeIncomingVoice)return 'Voice transcription is disabled';
  const audio=rawMsg.base64||content.audioMessage?.base64||await getEvolutionMediaBase64(instance.evolutionServerUrl,instance.evolutionInstanceId,rawMsg.key,rawMsg.message);
  if(!audio)throw Error('Audio is unavailable');
  const transcription=await transcribeAudio(audio,{provider:settings.sttProvider as 'groq'|'openai',prompt:'The assistant is named Whatsend.'});prompt=transcription.text;
 }
 if(isGroup){
  const {groupDetails}=await import('../group-service');
  const group=await groupDetails(tenantId,instanceId,remoteJid,false);
  const own=group.members.find(m=>m.phone===`+${instance.phoneNumber?.replace(/\D/g,'')}`);
  if(!own)return 'Connected account membership could not be verified';
  const contextInfo=messageContext(content);
  const targetId=contextInfo?.stanzaId;
  const quoted=typeof targetId==='string'?await db.query.messages.findFirst({where:and(eq(messages.tenantId,tenantId),eq(messages.instanceId,instanceId),eq(messages.remoteJid,remoteJid),eq(messages.evolutionMessageId,targetId),eq(messages.isFromMe,true))}):null;
  if(!shouldParticipateInGroup({isGroup:true,isAudio,botPhoneNumber:instance.phoneNumber,botAliases:[own.id,own.lid,own.phoneJid].filter((id):id is string=>!!id),verifiedBotReply:!!quoted,messageText:prompt,rawContent:content,rawKey:rawMsg.key}).shouldRespond)return 'Message does not address this agent';
 }
 const send=(suffix:string,payload:OutboundPayload)=>deliverAgentMessage({tenantId,instanceId,remoteJid,requestKey:`agent:${instanceId}:${remoteJid}:${rawMsg.key.id}:${suffix}`,payload});
 if(!prompt||prompt.startsWith('[Unsupported')||prompt==='[audio]')return 'Message has no supported text or transcription';
 if(!isGroup&&isHumanHandoffRequested(prompt)){
  await pauseAgentForContact(tenantId,instanceId,remoteJid,24,'Customer requested a human');
  await send('handover',{type:'text',text:'Automated replies are paused. Your request is available to the team in this conversation.'});return;
 }
 const history=await db.query.messages.findMany({where:and(eq(messages.tenantId,tenantId),eq(messages.instanceId,instanceId),eq(messages.remoteJid,remoteJid)),orderBy:[desc(messages.createdAt)],limit:16,columns:{isFromMe:true,messageText:true,evolutionMessageId:true}});
 const result=await processAgentConversation({tenantId,instanceId,remoteJid,userMessage:prompt,isAudio,systemPrompt:settings.systemPrompt,knowledgeText:settings.knowledgeText,voiceEnabled:settings.voiceEnabled,voiceMode:settings.voiceMode,memoryJid:speaker?.phoneJid||speaker?.id||remoteJid,allowReminders:!isGroup,sourceId:rawMsg.key.id,history:history.reverse().filter(m=>m.evolutionMessageId!==rawMsg.key.id).map(m=>({role:m.isFromMe?'assistant' as const:'user' as const,content:(m.messageText||'').slice(0,3000)}))});
 // Disable/handover changes made while the model ran take effect before delivery.
 const latest=await db.query.agentVoiceSettings.findFirst({where:and(eq(agentVoiceSettings.tenantId,tenantId),eq(agentVoiceSettings.instanceId,instanceId))});
 if(!latest?.aiEnabled||!latest.activatedAt||process.env.AGENT_RUNTIME_ENABLED!=='true'||await isHumanHandoverActive(tenantId,remoteJid,instanceId))return;
 let audioSent=false;
 if(result.shouldVoiceReply&&result.spokenText&&latest.voiceEnabled){
  let generated:Awaited<ReturnType<typeof synthesizeVoiceNote>>|undefined;
  try{generated=await synthesizeVoiceNote(result.spokenText,{voiceId:latest.voiceId});}catch{await logAgentActivity(tenantId,instanceId,remoteJid,'voice_synthesized','Speech generation unavailable; using text');}
  // Do not turn an uncertain audio delivery into a second text send.
  if(generated){await send('voice',{type:'audio',audio:generated.base64Audio,encoding:true});audioSent=true;}
 }
 if(!audioSent||latest.dualReplyTextAndVoice)await send('text',{type:'text',text:result.textResponse});
 await logAgentActivity(tenantId,instanceId,remoteJid,'reasoning','Agent response accepted by messaging outbox',{mode:audioSent?'voice':'text'});
}
