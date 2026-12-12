import { listGroupDirectory } from "@/lib/group-directory";
import { groupDirectoryQuery } from "@/lib/group-directory-contracts";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuthAndTenant } from "@/lib/auth";
import { authenticationError } from "@/lib/api-error";
import { groupDetails } from "@/lib/group-service";
import { EvolutionError } from "@/lib/evolution";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { tenantId } = await requireAuthAndTenant(req.headers.get("Authorization"));
    const instanceId = z.uuid().parse((await params).id);
    const query = new URL(req.url).searchParams;
    const jid = query.get("groupJid");
    if (jid) return NextResponse.json({ group: await groupDetails(tenantId, instanceId, jid) }, { headers: { "Cache-Control": "no-store" } });
    return NextResponse.json(await listGroupDirectory(tenantId, instanceId, groupDirectoryQuery.parse(Object.fromEntries(query))), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return authenticationError(error) || NextResponse.json({ error: error instanceof z.ZodError ? "Invalid group request." : error instanceof EvolutionError ? error.message : "Could not load groups." }, { status: error instanceof z.ZodError ? 400 : error instanceof EvolutionError ? (error.upstreamStatus >= 500 ? 502 : error.upstreamStatus) : 500 });
  }
}
