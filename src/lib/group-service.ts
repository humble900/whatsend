import { isGroupInboxEnabled } from "./group-features";
import { db } from "@/db";
import { whatsappInstances, whatsappGroups } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { evolutionApi, EvolutionError } from "./evolution";
import { groupJidSchema, normalizeGroup } from "./group-contracts";
import {providerContactNames} from "./provider-contact-names";
import { resolveGroupMemberNames } from "./group-member-names";

export async function cacheGroup(tenantId: string, instanceId: string, group: ReturnType<typeof normalizeGroup>, withMembers: boolean) {
  if (!isGroupInboxEnabled()) return;
  const values = { name: group.name, announcementOnly: group.announcementOnly, memberCount: group.memberCount, syncedAt: new Date(), ...(withMembers ? { members: group.members } : {}) };
  await db.insert(whatsappGroups).values({ tenantId, instanceId, remoteJid: group.id, ...values }).onConflictDoUpdate({ target: [whatsappGroups.tenantId, whatsappGroups.instanceId, whatsappGroups.remoteJid], set: values });
}

export async function authorizedGroupAccount(tenantId: string, instanceId: string, requireConnected = true) {
  const instance = await db.query.whatsappInstances.findFirst({ where: and(eq(whatsappInstances.tenantId, tenantId), eq(whatsappInstances.id, instanceId)) });
  if (!instance) throw new EvolutionError("Connection not found.", 404);
  if (requireConnected && instance.status !== "connected") throw new EvolutionError("Connect this WhatsApp account first.", 409);
  return instance;
}

export async function groupDetails(tenantId: string, instanceId: string, jid: string, resolveNames = true) {
  const groupJid = groupJidSchema.parse(jid);
  const instance = await authorizedGroupAccount(tenantId, instanceId);
  const [data,accountNames] = await Promise.all([evolutionApi(instance.evolutionServerUrl, `/group/findGroupInfos/${encodeURIComponent(instance.evolutionInstanceId)}?groupJid=${encodeURIComponent(groupJid)}`),resolveNames?providerContactNames(instance):Promise.resolve(new Map<string,string>())]);
  const group = normalizeGroup(data);
  if (group.id !== groupJid) throw new EvolutionError("Provider returned a different group.");
  if (resolveNames) group.members = await resolveGroupMemberNames(tenantId, instanceId, groupJid, group.members,db,true,accountNames);
  await cacheGroup(tenantId, instanceId, group, resolveNames);
  return group;
}
