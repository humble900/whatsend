import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuthAndTenant } from "@/lib/auth";
import { authenticationError } from "@/lib/api-error";
import { groupJidSchema } from "@/lib/group-contracts";
import { groupDetails, authorizedGroupAccount } from "@/lib/group-service";
import { saveGroupContacts } from "@/lib/group-contacts";
const schema=z.object({groupJid:groupJidSchema,listName:z.string().trim().min(1).max(200),memberIds:z.array(z.string().max(80)).min(1).max(5000)});
export async function POST(req:Request,{params}:{params:Promise<{id:string}>}){
 try{
  const {tenantId}=await requireAuthAndTenant(req.headers.get("Authorization"));
  const instanceId=z.uuid().parse((await params).id),input=schema.parse(await req.json());
  const account=await authorizedGroupAccount(tenantId,instanceId),group=await groupDetails(tenantId,instanceId,input.groupJid);
  const ownPhone=account.phoneNumber?.replace(/\D/g,"");
  if(!ownPhone||!group.members.some(member=>member.phone===`+${ownPhone}`))return NextResponse.json({error:"Group membership could not be verified."},{status:403});
  const wanted=new Set(input.memberIds),members=[...new Map(group.members.filter(member=>wanted.has(member.id)&&member.phone&&member.phone!==`+${ownPhone}`).map(member=>[member.phone!,member])).values()];
  if(!members.length)return NextResponse.json({error:"Select members with available phone numbers."},{status:400});
  await saveGroupContacts(tenantId,instanceId,input.groupJid,input.listName,members);
  return NextResponse.json({saved:members.length,listName:input.listName});
 }catch(error){return authenticationError(error)||NextResponse.json({error:error instanceof z.ZodError?"Invalid contact selection.":"Could not save group members."},{status:error instanceof z.ZodError?400:500});}
}
