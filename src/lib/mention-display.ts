export type MentionLabel = {id:string;name:string;aliases?:string[]};
export function mentionParts(text:string, labels:MentionLabel[]=[]){
 text=text||'';
 const tokens=new Map<string,MentionLabel>();
 for(const member of labels)for(const alias of [member.id,...(member.aliases||[])]){
  const digits=alias.split('@')[0].split(':')[0];
  if(/^\d+$/.test(digits))tokens.set(digits,member);
 }
 const result:{text:string;member?:MentionLabel}[]=[];
 const pattern=/(?<![\p{L}\p{N}_@])@(\d+)(?![\p{L}\p{N}_])/gu;
 let cursor=0;
 for(const match of text.matchAll(pattern)){
  const member=tokens.get(match[1]);if(!member)continue;
  if(match.index!>cursor)result.push({text:text.slice(cursor,match.index)});
  result.push({text:'@'+member.name,member});cursor=match.index!+match[0].length;
 }
 if(cursor<text.length)result.push({text:text.slice(cursor)});
 return result;
}
/** Draft labels are converted only when selected explicitly; deleted tokens never notify. */
export function prepareMentions(text:string, selected:MentionLabel[]){
 const used:string[]=[];
 for(const member of [...selected].filter(member=>selected.filter(other=>other.name===member.name).length===1).sort((a,b)=>b.name.length-a.name.length)){
  const token='@'+member.name;
  const escaped=token.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const pattern=new RegExp('(?<![\\p{L}\\p{N}_@])'+escaped+'(?![\\p{L}\\p{N}_])','gu');
  text=text.replace(pattern,()=>{used.push(member.id);return '@'+member.id.split('@')[0].split(':')[0];});
 }
 return {text,mentioned:[...new Set(used)]};
}
