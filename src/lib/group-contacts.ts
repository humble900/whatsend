import {db} from "@/db";
import {contacts} from "@/db/schema";
import {sql} from "drizzle-orm";
import type {GroupMember} from "./group-contracts";
/** Accept only members freshly resolved by the authorized group endpoint. */
export async function saveGroupContacts(tenantId:string,instanceId:string,groupJid:string,listName:string,members:GroupMember[],database:Pick<typeof db,"transaction">=db){
 await database.transaction(async tx=>{
  // Batches avoid a database round trip per member, while preserving existing CRM data.
  for(let offset=0;offset<members.length;offset+=200){
   const values=members.slice(offset,offset+200).filter(member=>member.phone).map(member=>({tenantId,instanceId,remoteJid:member.phone!.slice(1)+"@s.whatsapp.net",pushName:member.name,isSaved:true,metadata:{_listNames:[listName],_importedAt:new Date().toISOString(),_groupSource:groupJid}}));
   if(!values.length)continue;
   await tx.insert(contacts).values(values).onConflictDoUpdate({target:[contacts.tenantId,contacts.remoteJid],set:{isSaved:true,pushName:sql`coalesce(nullif(${contacts.pushName},''),excluded.push_name)`,metadata:sql`coalesce(${contacts.metadata},'{}'::jsonb)||jsonb_build_object('_listNames',(select jsonb_agg(distinct value) from jsonb_array_elements_text((case when jsonb_typeof(${contacts.metadata}->'_listNames')='array' then ${contacts.metadata}->'_listNames' else '[]'::jsonb end)||jsonb_build_array(${listName}::text))), '_groupSource',${groupJid}::text)`}});
  }
 });
}
