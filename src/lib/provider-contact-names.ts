import { evolutionApi } from "./evolution";
import { providerContactNameMap,providerContactNameRequest } from "./group-contracts";
const snapshots=new Map<string,{expires:number;names:Map<string,string>}>();
const pending=new Map<string,Promise<Map<string,string>>>();
/** Read the connected account's synchronized address book, not every member's profile. */
export async function providerContactNames(account:{tenantId:string;id:string;evolutionInstanceId:string;evolutionServerUrl:string}){
 const key=`${account.tenantId}:${account.id}`,cached=snapshots.get(key);
 if(cached&&cached.expires>Date.now())return cached.names;
 if(pending.has(key))return pending.get(key)!;
 const request=(async()=>{
  try{
   const request=providerContactNameRequest(account.evolutionInstanceId);
   const data=await evolutionApi(account.evolutionServerUrl,request.path,"POST",request.body,request.timeoutMs);
   const names=providerContactNameMap(data);
   if(snapshots.size>=20)snapshots.delete(snapshots.keys().next().value!);
   snapshots.set(key,{expires:Date.now()+300000,names});return names;
  }catch{
   const names=cached?.names||new Map<string,string>();snapshots.set(key,{expires:Date.now()+30000,names});return names;
  }finally{pending.delete(key);}
 })();pending.set(key,request);return request;
}
