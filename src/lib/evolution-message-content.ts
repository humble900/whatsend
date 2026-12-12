/** Normalize provider wrappers without treating protocol events as chat text. */
export function unwrapMessage(content:any):any {
 for(let n=0;n<8&&content;n++){
  const nested=content.ephemeralMessage?.message||content.viewOnceMessage?.message||content.viewOnceMessageV2?.message||content.documentWithCaptionMessage?.message||content.editedMessage?.message;
  if(!nested)break;content=nested;
 }
 return content||{};
}
export function normalizeIncomingMessage(input:any):{message:any;editedAt?:number}|null {
 if(!input||typeof input!=='object')return null;
 const msg=input.update?.message?{...input,...input.update}:input;
 let content=unwrapMessage(msg.message);
 if(msg.contextInfo&&typeof msg.contextInfo==='object')content={...content,contextInfo:msg.contextInfo};
 const protocol=content.protocolMessage;
 if(protocol){
  if(![14,'MESSAGE_EDIT'].includes(protocol.type)||!protocol.editedMessage||typeof protocol.key?.id!=='string')return null;
  if(protocol.key.remoteJid&&protocol.key.remoteJid!==msg.key?.remoteJid)return null;
  const editedAt=Number(protocol.timestampMs);
  if(!Number.isFinite(editedAt)||editedAt<=0||editedAt>Date.now()+300000)return null;
  return {message:{...msg,key:{...msg.key,id:protocol.key.id},message:unwrapMessage(protocol.editedMessage)},editedAt};
 }
 const edited=!!msg.message?.editedMessage || !!input.update?.message || msg.status==='EDITED';
 const stamp=Number(msg.messageTimestamp);
 if(edited){
  const editedAt=stamp>1e12?stamp:stamp*1000;
  if(!Number.isFinite(editedAt)||editedAt<=0||editedAt>Date.now()+300000)return null;
  return {message:{...msg,message:content},editedAt};
 }
 return {message:{...msg,message:content}};
}
export function messageContext(content:any,providerContext?:any):any {
 return ['extendedTextMessage','audioMessage','imageMessage','videoMessage','documentMessage','stickerMessage','buttonsResponseMessage','listResponseMessage','templateButtonReplyMessage'].map(key=>content?.[key]?.contextInfo).find(Boolean)||content?.contextInfo||(providerContext&&typeof providerContext==='object'?providerContext:{}) ;
}
