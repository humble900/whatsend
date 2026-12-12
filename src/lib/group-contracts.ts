import { z } from "zod";

export const groupJidSchema = z.string().max(50).regex(/^\d+(?:-\d+)?@g\.us$/, "Invalid WhatsApp group identifier.");
const personJid = z.string().regex(/^\d+(?::\d+)?@(?:s\.whatsapp\.net|lid)$/);
const cleanName = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 255) || null : null;

export function personDisplayName(value:unknown){
 const name=cleanName(value);
 return name&&!/^\+?[\d\s()-]+$/.test(name)&&!/@(?:s\.whatsapp\.net|lid|g\.us)$/.test(name)&&name!=="Group member"?name:null;
}

/** Never interpret a LID as a phone number. Provider mappings are optional. */
export function groupMemberIdentity(input: Record<string, unknown>) {
  const candidates = [input.id, input.participant, input.participantAlt, input.phoneNumber, input.lid];
  const jids = candidates.filter((value): value is string => personJid.safeParse(value).success);
  const id = jids[0];
  if (!id) return null;
  const phones = [...new Set(jids.filter(value => value.endsWith("@s.whatsapp.net")).map(value => `${value.split("@")[0].split(":")[0]}@s.whatsapp.net`))];
  // Conflicting provider mappings must not identify or authorize the wrong person.
  const phoneJid = phones.length === 1 ? phones[0] : null;
  const digits = phoneJid?.split("@")[0].split(":")[0];
  const phone = digits && /^\d{7,15}$/.test(digits) ? `+${digits}` : null;
  const name = personDisplayName(input.name) || personDisplayName(input.notify) || personDisplayName(input.pushName);
  return { id, lid: jids.find(value => value.endsWith("@lid")) || null, phoneJid, phone,
    name: name || phone || "Group member", nameSource: name ? "provider" : phone ? "phone" : "fallback",
    role: input.admin === "superadmin" ? "owner" : input.admin === "admin" ? "admin" : "member" };
}
export type GroupMember = NonNullable<ReturnType<typeof groupMemberIdentity>>;

export function normalizeGroup(input: Record<string, unknown>) {
  const id = groupJidSchema.parse(input.id);
  return { id, name: cleanName(input.subject) || "WhatsApp group", announcementOnly: input.announce === true,
    memberCount: typeof input.size === "number" && Number.isInteger(input.size) && input.size >= 0 ? input.size : null,
    members: Array.isArray(input.participants) ? input.participants.flatMap(value => {
      if (!value || typeof value !== "object") return [];
      const member = groupMemberIdentity(value); return member ? [member] : [];
    }) : [] };
}

export function providerContactNameMap(input:unknown){
 const result=new Map<string,string>();
 if(!Array.isArray(input))return result;
 for(const contact of input){
  if(!contact||typeof contact!=="object")continue;
  const identity=groupMemberIdentity({id:contact.remoteJid||contact.id,phoneNumber:contact.phoneNumber,lid:contact.lid});
  if(!identity)continue;
  const name=[contact.name,contact.notify,contact.pushName].map(personDisplayName).find(Boolean);
  if(typeof name!=="string")continue;
  for(const alias of [identity.id,identity.phoneJid,identity.lid])if(alias)result.set(alias,name.trim().slice(0,255));
 }
 return result;
}

/** Without page/offset Evolution returns the complete synchronized address book. */
export function providerContactNameRequest(instanceId:string){
 return {path:`/chat/findContacts/${encodeURIComponent(instanceId)}`,body:{where:{}},timeoutMs:20000};
}
