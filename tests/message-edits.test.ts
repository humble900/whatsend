import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeIncomingMessage} from '../src/lib/evolution-message-content';
import {shouldParticipateInGroup} from '../src/lib/agent/group-participation';
const key={id:'event',remoteJid:'123@g.us',participant:'456@s.whatsapp.net',fromMe:false};
test('protocol edit targets original message and preserves authenticated actor',()=>{
 const result=normalizeIncomingMessage({key,message:{protocolMessage:{type:14,key:{id:'original',remoteJid:key.remoteJid},timestampMs:1700000000000,editedMessage:{conversation:'corrected'}}}});
 assert.equal(result?.message.key.id,'original');assert.equal(result?.message.key.participant,key.participant);
 assert.equal(result?.message.message.conversation,'corrected');assert.equal(result?.editedAt,1700000000000);
});
test('Baileys update edit unwraps content and seconds timestamp',()=>{
 const result=normalizeIncomingMessage({key,update:{message:{editedMessage:{message:{conversation:'updated'}}},messageTimestamp:1700000000}});
 assert.equal(result?.message.message.conversation,'updated');assert.equal(result?.editedAt,1700000000000);
});
test('protocol system events and cross-conversation edits are ignored',()=>{
 assert.equal(normalizeIncomingMessage({key,message:{protocolMessage:{type:0,key}}}),null);
 assert.equal(normalizeIncomingMessage({key,message:{protocolMessage:{type:14,key:{id:'original',remoteJid:'other@g.us'},timestampMs:1700000000000,editedMessage:{conversation:'wrong'}}}}),null);
});
test('voice metadata supports device aliases, malformed mentions and verified quotes',()=>{
 const context={isGroup:true,botPhoneNumber:'123',botAliases:['789:2@lid'],messageText:'[audio]',rawKey:key,rawContent:{audioMessage:{contextInfo:{mentionedJid:[null,42,'789@lid']}}}};
 assert.equal(shouldParticipateInGroup(context).shouldRespond,true);
 assert.equal(shouldParticipateInGroup({...context,rawContent:{audioMessage:{contextInfo:{mentionedJid:['7890@lid']}}}}).shouldRespond,false);
 assert.equal(shouldParticipateInGroup({...context,rawContent:{audioMessage:{}},verifiedBotReply:true}).shouldRespond,true);
});

test('spoken bot invocation can address the agent without unsupported audio metadata',()=>{
 const base={isGroup:true,botPhoneNumber:'123',messageText:'Whatsend please reply with a voice note',rawKey:key,rawContent:{audioMessage:{}}};
 assert.equal(shouldParticipateInGroup(base).shouldRespond,true);
 assert.equal(shouldParticipateInGroup({...base,messageText:'Please tell John I will be late'}).shouldRespond,false);
});

test('voice invocation tolerates transcription of the brand without loose text mention matching',()=>{
 const ctx={isGroup:true,isAudio:true,botPhoneNumber:'123',messageText:'Watsend, please respond',rawKey:key,rawContent:{audioMessage:{}}};
 assert.equal(shouldParticipateInGroup(ctx).shouldRespond,true);
 assert.equal(shouldParticipateInGroup({...ctx,isAudio:false}).shouldRespond,false);
 assert.equal(shouldParticipateInGroup({...ctx,messageText:'We talked about Watsend yesterday'}).shouldRespond,false);
});

test('Evolution flattened text preserves root-level mention and reply context',()=>{
 const normalized=normalizeIncomingMessage({key,message:{conversation:'Please help'},contextInfo:{mentionedJid:['123@lid'],stanzaId:'bot-message'}});
 assert.deepEqual(normalized?.message.message.contextInfo.mentionedJid,['123@lid']);
 assert.equal(shouldParticipateInGroup({isGroup:true,botPhoneNumber:null,botAliases:['123@lid'],messageText:'Please help',rawKey:key,rawContent:normalized?.message.message}).shouldRespond,true);
});

test('explicit typed handle is recognized anywhere without responding to ordinary brand discussion',()=>{
 const ctx={isGroup:true,botPhoneNumber:null,messageText:'Please @Whatsend help with this',rawKey:key,rawContent:{conversation:'Please @Whatsend help with this'}};
 assert.equal(shouldParticipateInGroup(ctx).shouldRespond,true);
 assert.equal(shouldParticipateInGroup({...ctx,messageText:'We talked about Whatsend yesterday'}).shouldRespond,false);
});
