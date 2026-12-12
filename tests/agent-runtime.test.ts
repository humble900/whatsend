import test from 'node:test';
import assert from 'node:assert/strict';
import {selectVoiceReply,executeAgentTool,processAgentConversation} from '../src/lib/agent/agent-core';
import {shouldParticipateInGroup} from '../src/lib/agent/group-participation';
const input={tenantId:'fixture',instanceId:'fixture',remoteJid:'123@g.us',userMessage:'What are your hours?',isAudio:false,allowReminders:false,knowledgeText:'Open 9am–5pm'};
test('voice mode respects explicit text and disabled speech',()=>{
 assert.equal(selectVoiceReply({...input,isAudio:true,userMessage:'reply in text'}),false);
 assert.equal(selectVoiceReply({...input,userMessage:'send a voice note'}),true);
 assert.equal(selectVoiceReply({...input,isAudio:true,voiceEnabled:false}),false);
 assert.equal(selectVoiceReply({...input,isAudio:true,voiceMode:'text'}),false);
});
test('group tool scope blocks personal mutations before any DB access',async()=>{
 await assert.rejects(executeAgentTool('create_reminder',{prompt:'test',delayMinutes:5},input),/unavailable in groups/);
 await assert.rejects(executeAgentTool('create_reminder',{prompt:'test',delayMinutes:-5},input));
 assert.deepEqual(await executeAgentTool('business_information',{},input),{information:input.knowledgeText});
 await assert.rejects(executeAgentTool('send_email',{},input),/unavailable/);
});
test('group identity matching uses exact aliases and verified quote provenance',()=>{
 const ctx={isGroup:true,botPhoneNumber:'15551234567',messageText:'hello',rawKey:{},rawContent:{extendedTextMessage:{contextInfo:{mentionedJid:['155512345678@s.whatsapp.net'],participant:'15551234567@s.whatsapp.net'}}}};
 assert.equal(shouldParticipateInGroup(ctx).shouldRespond,false);
 assert.equal(shouldParticipateInGroup({...ctx,botAliases:['123@lid'],rawContent:{extendedTextMessage:{contextInfo:{mentionedJid:['123@lid']}}}}).shouldRespond,true);
 assert.equal(shouldParticipateInGroup({...ctx,verifiedBotReply:true}).shouldRespond,true);
});
test('bounded model loop executes a real registered tool and returns its result',async()=>{
 const original=globalThis.fetch,key=process.env.OPENAI_API_KEY,groq=process.env.GROQ_API_KEY;let calls=0;
 process.env.OPENAI_API_KEY='test-only';delete process.env.GROQ_API_KEY;
 globalThis.fetch=async(_url,options)=>{
  const body=JSON.parse(String(options?.body));calls++;
  if(calls===1){assert.ok(body.tools.some((t:any)=>t.function.name==='business_information'));return new Response(JSON.stringify({choices:[{message:{role:'assistant',content:null,tool_calls:[{id:'call1',type:'function',function:{name:'business_information',arguments:'{}'}}]}}]}));}
  assert.ok(body.messages.some((m:any)=>m.role==='tool'&&m.content.includes('9am')));
  return new Response(JSON.stringify({choices:[{message:{role:'assistant',content:'We are open 9am–5pm.'}}]}));
 };
 try{const response=await processAgentConversation(input);assert.equal(response.textResponse,'We are open 9am–5pm.');assert.equal(calls,2);}
 finally{globalThis.fetch=original;if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key;if(groq!==undefined)process.env.GROQ_API_KEY=groq;}
});
