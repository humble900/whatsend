import {contacts} from "@/db/schema";
import {sql} from "drizzle-orm";
/** Preserve a user's saved label; a numeric placeholder can still gain a real name. */
export function contactNameUpdate(name:string){
 return sql`case when ${contacts.isSaved}=true and nullif(trim(${contacts.pushName}),'') is not null and trim(${contacts.pushName}) not in (${contacts.remoteJid},split_part(${contacts.remoteJid},'@',1),'+'||split_part(${contacts.remoteJid},'@',1)) then ${contacts.pushName} else ${name} end`;
}
