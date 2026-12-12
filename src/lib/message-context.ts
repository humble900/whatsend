import {messageContext} from "./evolution-message-content";
import { groupMemberIdentity } from "./group-contracts";

export type QuotedMessage = { id:string; participant:string|null; text:string; type:string };
/** Conversation context is untrusted content, never permission to call tools. */
export function incomingMessageContext(content:Record<string,any>):{quoted?:QuotedMessage;mentions?:string[]}{
  const context=messageContext(content);
  if(!context)return {};
  const mentions=Array.isArray(context.mentionedJid)?[...new Set(context.mentionedJid.slice(0,1024).flatMap((id:unknown)=>typeof id==="string"&&groupMemberIdentity({id})?[id]:[]))] as string[]:[];
  const result:{quoted?:QuotedMessage;mentions?:string[]}={...(mentions.length?{mentions}:{})};
  if(typeof context.stanzaId!=="string"||!context.stanzaId.length||context.stanzaId.length>255)return result;
  let message=context.quotedMessage;
  for(let depth=0;depth<5&&message;depth++){
    const nested=message.ephemeralMessage?.message||message.viewOnceMessage?.message||message.viewOnceMessageV2?.message||message.documentWithCaptionMessage?.message;
    if(!nested)break;message=nested;
  }
  const type=message?.imageMessage?"image":message?.videoMessage?"video":message?.audioMessage?"audio":message?.documentMessage?"document":message?.stickerMessage?"sticker":"text";
  const text=message?.conversation||message?.extendedTextMessage?.text||message?.imageMessage?.caption||message?.videoMessage?.caption||message?.documentMessage?.fileName||`[${type==='text'?'Message':type}]`;
  result.quoted={id:context.stanzaId,participant:groupMemberIdentity({id:context.participant})?.id||null,text:typeof text==="string"?text.slice(0,500):"[Message]",type};
  return result;
}
