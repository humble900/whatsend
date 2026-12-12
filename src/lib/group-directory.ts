import { randomUUID } from "node:crypto";
import { db } from "@/db";
import { whatsappGroups, whatsappGroupSync } from "@/db/schema";
import { and, eq, asc, ilike, sql } from "drizzle-orm";
import type { z } from "zod";
import { groupDirectoryQuery } from "./group-directory-contracts";
import { isGroupInboxEnabled } from "./group-features";
import { authorizedGroupAccount } from "./group-service";
import { evolutionApi, EvolutionError } from "./evolution";
import { normalizeGroup } from "./group-contracts";

type Filters = z.infer<typeof groupDirectoryQuery>;
const refreshes = new Map<string,Promise<void>>();
export async function readGroupDirectory(tenantId:string,instanceId:string,filters:Filters,database:Pick<typeof db,"select"|"query">=db){
  const state=await database.query.whatsappGroupSync.findFirst({where:and(eq(whatsappGroupSync.tenantId,tenantId),eq(whatsappGroupSync.instanceId,instanceId))});
  if(!state)return null;
  const pattern=`%${filters.q.replace(/[\\%_]/g,"\\$&")}%`;
  const rows=await database.select({id:whatsappGroups.remoteJid,name:whatsappGroups.name,memberCount:whatsappGroups.memberCount,announcementOnly:whatsappGroups.announcementOnly}).from(whatsappGroups).where(and(eq(whatsappGroups.tenantId,tenantId),eq(whatsappGroups.instanceId,instanceId),eq(whatsappGroups.discoveryId,state.discoveryId),filters.q?ilike(whatsappGroups.name,pattern):undefined)).orderBy(asc(whatsappGroups.name),asc(whatsappGroups.remoteJid)).limit(filters.limit+1).offset(filters.offset);
  return {groups:rows.slice(0,filters.limit),hasMore:rows.length>filters.limit,pageSize:filters.limit,totalGroups:state.groupCount,lastSyncedAt:state.syncedAt.toISOString(),stale:Date.now()-state.syncedAt.getTime()>300000};
}

async function refreshDirectory(tenantId:string,instanceId:string){
  const instance=await authorizedGroupAccount(tenantId,instanceId);
  await db.transaction(async tx=>{
    const [lock]=await tx.execute(sql`select pg_try_advisory_xact_lock(hashtext(${`group-directory:${tenantId}:${instanceId}`})) as acquired`);
    if(!lock?.acquired)throw new EvolutionError("A group refresh is already running. Try again shortly.",409);
    const data=await evolutionApi(instance.evolutionServerUrl,`/group/fetchAllGroups/${encodeURIComponent(instance.evolutionInstanceId)}?getParticipants=false`,"GET",undefined,45000);
    if(!Array.isArray(data))throw new EvolutionError("Provider returned invalid group results.");
    let groups:ReturnType<typeof normalizeGroup>[];
    try{groups=[...new Map(data.map(value=>{const group=normalizeGroup(value);return [group.id,group] as const;})).values()];}catch{throw new EvolutionError("Provider returned invalid group metadata.");}
    const discoveryId=randomUUID(),syncedAt=new Date();
    for(let offset=0;offset<groups.length;offset+=200){
      await tx.insert(whatsappGroups).values(groups.slice(offset,offset+200).map(group=>({tenantId,instanceId,remoteJid:group.id,name:group.name,memberCount:group.memberCount,announcementOnly:group.announcementOnly,discoveryId,syncedAt}))).onConflictDoUpdate({target:[whatsappGroups.tenantId,whatsappGroups.instanceId,whatsappGroups.remoteJid],set:{name:sql`excluded.name`,memberCount:sql`excluded.member_count`,announcementOnly:sql`excluded.announcement_only`,discoveryId,syncedAt}});
    }
    await tx.insert(whatsappGroupSync).values({tenantId,instanceId,discoveryId,syncedAt,groupCount:groups.length}).onConflictDoUpdate({target:[whatsappGroupSync.tenantId,whatsappGroupSync.instanceId],set:{discoveryId,syncedAt,groupCount:groups.length}});
  });
}

export async function listGroupDirectory(tenantId:string,instanceId:string,filters:Filters){
  if(!isGroupInboxEnabled())throw new EvolutionError("Group browsing is not enabled.",409);
  await authorizedGroupAccount(tenantId,instanceId,false);
  let cached=await readGroupDirectory(tenantId,instanceId,filters);
  if(!cached||filters.refresh==="true"){
    const key=`${tenantId}:${instanceId}`;
    let refresh=refreshes.get(key);
    if(!refresh){refresh=refreshDirectory(tenantId,instanceId).finally(()=>refreshes.delete(key));refreshes.set(key,refresh);}
    await refresh;
    cached=await readGroupDirectory(tenantId,instanceId,filters);
  }
  if(!cached)throw new EvolutionError("Group discovery did not complete. Please refresh.");
  return cached;
}
