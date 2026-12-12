import test from "node:test";
import assert from "node:assert/strict";
import { groupJidSchema, groupMemberIdentity, normalizeGroup, providerContactNameMap, providerContactNameRequest } from "../src/lib/group-contracts";
import { destinationJid, evolutionMessageRequest, phoneSchema, outboundPayloadSchema, historySyncDestinationSchema } from "../src/lib/messaging-contracts";
import { conversationJid, phoneJid, receiptStatus } from "../src/lib/evolution-events";
import { incomingMessageContext } from "../src/lib/message-context";
import { groupDirectoryQuery } from "../src/lib/group-directory-contracts";

test("group destinations preserve current and legacy JIDs without weakening phone validation", () => {
  for (const jid of ["120363123456789@g.us", "15555550123-1234567890@g.us"]) {
    assert.equal(destinationJid({kind:"group",groupJid:jid}),jid);
    assert.equal((evolutionMessageRequest(jid,{type:"text",text:"Hello group"}).body as {number:string}).number,jid);
    assert.equal(phoneSchema.safeParse(jid).success,false);
  }
  for (const jid of ["123@lid", "123@s.whatsapp.net", "../group@g.us", "123@g.us?admin=true"]) assert.equal(groupJidSchema.safeParse(jid).success,false);
  assert.equal(destinationJid({kind:"direct",phone:"+1 555 555 0123"}),"15555550123@s.whatsapp.net");
});
test("native voice targets the group without replacing it with a phone", () => {
  const request=evolutionMessageRequest("120363123456789@g.us",{type:"audio",audio:"aGVsbG8=",encoding:true});
  assert.equal(request.path,"sendWhatsAppAudio");
  assert.equal((request.body as {number:string}).number,"120363123456789@g.us");
});
test("LID-only members never acquire an invented phone number", () => {
  const member=groupMemberIdentity({id:"987654321234567@lid",pushName:"Ada"});
  assert.equal(member?.phone,null);assert.equal(member?.name,"Ada");assert.equal(member?.lid,"987654321234567@lid");
});
test("alternate participant identity resolves phone and preserves sender identity", () => {
  const member=groupMemberIdentity({participant:"987@lid",participantAlt:"15555550123@s.whatsapp.net",pushName:"Ada",admin:"admin"});
  assert.equal(member?.id,"987@lid");assert.equal(member?.phone,"+15555550123");assert.equal(member?.role,"admin");
  assert.equal(groupMemberIdentity({id:"123@g.us"}),null);
});
test("missing group metadata remains usable and identical names do not merge members", () => {
  const group=normalizeGroup({id:"120363123@g.us",participants:[{id:"123@lid",name:"Ada"},{id:"456@lid",name:"Ada"},null]});
  assert.equal(group.name,"WhatsApp group");assert.equal(group.members.length,2);
  assert.notEqual(group.members[0].id,group.members[1].id);
});
test("conflicting phone mappings cannot identify a member as either number", () => {
  const member=groupMemberIdentity({id:"987@lid",participantAlt:"15555550123@s.whatsapp.net",phoneNumber:"15555550456@s.whatsapp.net"});
  assert.equal(member?.phone,null);assert.equal(member?.phoneJid,null);
});
test("conversation routing accepts groups while contact routing stays direct-only",()=>{
  assert.equal(conversationJid({remoteJid:"120363123@g.us"}),"120363123@g.us");
  assert.equal(phoneJid({remoteJid:"120363123@g.us"}),null);
  assert.equal(conversationJid({remoteJid:"123@lid",remoteJidAlt:"15555550123@s.whatsapp.net"}),"15555550123@s.whatsapp.net");
  assert.equal(conversationJid({remoteJid:"status@broadcast"}),null);
});
test("one member acknowledgement cannot mark an entire group read",()=>{
  assert.equal(receiptStatus({key:{remoteJid:"120363123@g.us"},status:"READ"}),undefined);
  assert.equal(receiptStatus({key:{participant:"123@lid"},status:3}),undefined);
  assert.equal(receiptStatus({key:{remoteJid:"15555550123@s.whatsapp.net"},status:"READ"}),"read");
});
test("invalid member counts cannot enter the group cache",()=>{
  for(const size of [-1,1.5,Infinity])assert.equal(normalizeGroup({id:"120363123@g.us",size}).memberCount,null);
});
test("incoming quotes keep the referenced message and speaker, with deduplicated valid mentions",()=>{
 const context=incomingMessageContext({extendedTextMessage:{text:"Reply",contextInfo:{stanzaId:"quoted-fixture",participant:"123@lid",quotedMessage:{ephemeralMessage:{message:{conversation:"Original message"}}},mentionedJid:["123@lid","123@lid","15555550123@s.whatsapp.net","120363123@g.us",null]}}});
 assert.deepEqual(context.mentions,["123@lid","15555550123@s.whatsapp.net"]);assert.equal(context.quoted?.id,"quoted-fixture");assert.equal(context.quoted?.participant,"123@lid");assert.equal(context.quoted?.text,"Original message");
});
test("quoted media previews are bounded and malformed quote metadata cannot create a reference",()=>{
 assert.equal(incomingMessageContext({imageMessage:{contextInfo:{stanzaId:"image-quote",quotedMessage:{imageMessage:{caption:"a".repeat(900)}}}}}).quoted?.text.length,500);
 assert.equal(incomingMessageContext({audioMessage:{contextInfo:{stanzaId:12,mentionedJid:["123@lid"]}}}).quoted,undefined);
 assert.deepEqual(incomingMessageContext({conversation:"No context"}),{});
});
test("group directory bounds search and page sizes",()=>{
 assert.equal(groupDirectoryQuery.parse({}).limit,50);assert.equal(groupDirectoryQuery.safeParse({limit:51}).success,false);assert.equal(groupDirectoryQuery.safeParse({offset:-1}).success,false);assert.equal(groupDirectoryQuery.safeParse({q:"a".repeat(121)}).success,false);
});

test("group reactions preserve participant and group addressing",()=>{
 const payload=outboundPayloadSchema.parse({type:"reaction",key:{id:"original",remoteJid:"120363123456789@g.us",fromMe:false,participant:"123456789@lid"},reaction:"👍"});
 const request=evolutionMessageRequest("120363123456789@g.us",payload);
 assert.equal(request.path,"sendReaction");assert.deepEqual(request.body,{key:{id:"original",remoteJid:"120363123456789@g.us",fromMe:false,participant:"123456789@lid"},reaction:"👍"});
});
test("group mentions survive transport while internal reply identifiers stay private",()=>{
 const payload=outboundPayloadSchema.parse({type:"text",text:"Hello @15555550123",mentioned:["15555550123@s.whatsapp.net"],replyTo:"original"});
 const body=evolutionMessageRequest("120363123456789@g.us",payload).body;
 assert.deepEqual((body as {mentioned:string[]}).mentioned,["15555550123@s.whatsapp.net"]);assert.equal("replyTo" in body,false);
 assert.equal(outboundPayloadSchema.safeParse({type:"text",text:"Hi",mentioned:["123@g.us"]}).success,false);
});

test("contact list compatibility preserves primary and additional lists and safe exports",async()=>{
 const {contactListNames,csvCell,vcardText}=await import('../src/lib/contact-lists');
 assert.deepEqual(contactListNames({_listName:'Existing',_listNames:['Group','Existing',null]}),['Existing','Group']);
 assert.equal(csvCell('=HYPERLINK("bad")'),'"\'=HYPERLINK(""bad"")"');
 assert.equal(vcardText('Ada;Admin\nNext'),'Ada\\;Admin\\nNext');
});

test("account contact names ignore group titles and numeric placeholders and keep LIDs opaque",()=>{
 const names=providerContactNameMap([{remoteJid:'15555550123@s.whatsapp.net',pushName:'Saved phone name'},{remoteJid:'999@lid',name:'Private member'},{remoteJid:'120363123@g.us',pushName:'Not a person'},{remoteJid:'15555550444@s.whatsapp.net',pushName:'15555550444'}]);
 assert.equal(names.get('15555550123@s.whatsapp.net'),'Saved phone name');assert.equal(names.get('999@lid'),'Private member');
 assert.equal(names.has('999@s.whatsapp.net'),false);assert.equal(names.size,2);
});

test("saved-name lookup does not truncate large address books or time out before observed provider responses",()=>{
 const request=providerContactNameRequest('account/name');
 assert.equal(request.path,'/chat/findContacts/account%2Fname');
 assert.equal('offset' in request.body,false);assert.equal('page' in request.body,false);assert.ok(request.timeoutMs>=15000);
 const rows=Array.from({length:6001},(_,index)=>({remoteJid:`1555${String(index).padStart(7,'0')}@s.whatsapp.net`,pushName:index===6000?'Saved beyond old limit':String(index)}));
 const names=providerContactNameMap(rows);assert.equal(names.get(rows[6000].remoteJid),'Saved beyond old limit');
});

test("history sync accepts explicit group destinations without weakening individual phone validation",()=>{
 assert.deepEqual(historySyncDestinationSchema.parse({groupJid:'120363123456789@g.us'}),{groupJid:'120363123456789@g.us'});
 assert.deepEqual(historySyncDestinationSchema.parse({phone:'+1 555 555 0123'}),{phone:'15555550123'});
 assert.equal(historySyncDestinationSchema.safeParse({phone:'120363123456789@g.us'}).success,false);
 assert.equal(historySyncDestinationSchema.safeParse({phone:'15555550123',groupJid:'120363123456789@g.us'}).success,false);
});

test("plain group sends omit empty mention arrays rejected by Evolution",()=>{
 for(const payload of [{type:'text',text:'Plain group message',mentioned:[]},{type:'media',mediatype:'image',media:'aGVsbG8=',caption:'Caption',mentioned:[]}]){
  const request=evolutionMessageRequest('120363123456789@g.us',outboundPayloadSchema.parse(payload));
  assert.equal('mentioned' in request.body,false);
  assert.equal((request.body as {number:string}).number,'120363123456789@g.us');
 }
});
