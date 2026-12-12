import { db } from "@/db";
import { contacts, messages } from "@/db/schema";
import { and, eq, or, inArray, desc, sql } from "drizzle-orm";
import {personDisplayName} from "./group-contracts";
import type { groupMemberIdentity } from "./group-contracts";

type Member = NonNullable<ReturnType<typeof groupMemberIdentity>>;
export async function resolveGroupMemberNames(tenantId: string, instanceId: string, jid: string, members: Member[], database: Pick<typeof db,"select"|"selectDistinctOn"> = db, includeObserved = true, accountNames:ReadonlyMap<string,string> = new Map()) {
  if (!members.length) return members;
  const phones = [...new Set(members.flatMap(member => member.phoneJid ? [member.phoneJid] : []))];
  const [known, observed] = await Promise.all([
    phones.length ? database.select({jid:contacts.remoteJid,name:contacts.pushName,saved:contacts.isSaved,metadata:contacts.metadata}).from(contacts).where(and(eq(contacts.tenantId,tenantId),inArray(contacts.remoteJid,phones),or(eq(contacts.isSaved,true),eq(contacts.instanceId,instanceId)))) : [],
    includeObserved ? database.selectDistinctOn([sql`${messages.payload}->'sender'->>'id'`],{sender:sql<Member>`${messages.payload}->'sender'`,time:messages.createdAt}).from(messages).where(and(eq(messages.tenantId,tenantId),eq(messages.instanceId,instanceId),eq(messages.remoteJid,jid),eq(messages.isFromMe,false),sql`${messages.payload}->'sender'->>'nameSource' = 'provider'`)).orderBy(sql`${messages.payload}->'sender'->>'id'`,desc(messages.createdAt)) : [],
  ]);
  const contactNames = new Map(known.map(contact => {
    const metadata = contact.metadata as Record<string,unknown> | null;
    const savedName = contact.saved ? [metadata?.name,metadata?.full_name,metadata?.fullName,[metadata?.first_name,metadata?.last_name].filter(value=>typeof value==="string").join(" ")].map(personDisplayName).find(Boolean) : null;
    return [contact.jid,{name:savedName || personDisplayName(contact.name),source:contact.saved ? "saved_contact" : "contact"}];
  }));
  const observedNames = new Map<string,{name:string;time:number}>();
  for (const row of observed) {
    if (typeof row.sender?.name !== "string") continue;
    const name = personDisplayName(row.sender.name); if (!name) continue;
    for (const key of [row.sender.id,row.sender.lid,row.sender.phoneJid]) {
      if (key && (!observedNames.has(key) || observedNames.get(key)!.time < row.time.getTime())) observedNames.set(key,{name,time:row.time.getTime()});
    }
  }
  return members.map(member => {
    const contact = member.phoneJid ? contactNames.get(member.phoneJid) : undefined;
    if (contact?.name&&contact.source==="saved_contact") return {...member,name:contact.name,nameSource:contact.source};
    const accountName=[member.id,member.phoneJid,member.lid].flatMap(alias=>alias&&accountNames.has(alias)?[accountNames.get(alias)!]:[])[0];
    if(accountName)return {...member,name:accountName,nameSource:"account_contact"};
    if (contact?.name) return {...member,name:contact.name,nameSource:contact.source};
    if (member.nameSource === "provider") return member;
    const name = [member.id,member.lid,member.phoneJid].flatMap(key => key && observedNames.has(key) ? [observedNames.get(key)!] : []).sort((a,b)=>b.time-a.time)[0]?.name;
    return name ? {...member,name,nameSource:"message"} : member;
  });
}
