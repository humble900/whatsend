import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuthAndTenant } from "@/lib/auth";
import { authenticationError } from "@/lib/api-error";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import { campaignReassignSchema, reassignCampaignSenders } from "@/lib/campaign-service";
import { MessagingError } from "@/lib/outbound-service";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { tenantId, userId } = await requireAuthAndTenant(req.headers.get("Authorization"));
    const { id } = await params;
    z.uuid().parse(id);
    const body = campaignReassignSchema.parse(await req.json());
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${id}))`);
      return reassignCampaignSenders(tx, id, tenantId, userId, body);
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    const auth = authenticationError(error);
    if (auth) return auth;
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues[0]?.message }, { status: 400 });
    }
    if (error instanceof MessagingError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { error: "Could not reassign campaign sending accounts." },
      { status: 500 },
    );
  }
}
