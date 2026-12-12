import test from 'node:test';
import assert from 'node:assert/strict';
import {mentionParts,prepareMentions} from '../src/lib/mention-display';
const member={id:'123456789@lid',name:'Ada (Team)',aliases:['2349001234567@s.whatsapp.net']};
test('mentions display names for verified phone and LID aliases only',()=>{
 assert.equal(mentionParts('@123456789 hello @2349001234567',[member]).map(p=>p.text).join(''),'@Ada (Team) hello @Ada (Team)');
 assert.equal(mentionParts('a@123456789 @1234567890 @999',[member]).map(p=>p.text).join(''),'a@123456789 @1234567890 @999');
});
test('draft names preserve wire identity and deleted mentions do not notify',()=>{
 assert.deepEqual(prepareMentions('Hello @Ada (Team)!',[member]),{text:'Hello @123456789!',mentioned:[member.id]});
 assert.deepEqual(prepareMentions('Hello',[member]),{text:'Hello',mentioned:[]});
});
