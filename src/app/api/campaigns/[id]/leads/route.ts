import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuthAndTenant } from "@/lib/auth";
import { authenticationError } from "@/lib/api-error";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import {
  addCampaignLeadsToCampaign,
  campaignLeadSchema,
  getCampaign,
  removeCampaignLeadsFromCampaign,
} from "@/lib/campaign-service";
import { MessagingError } from "@/lib/outbound-service";

async function edit(req: Request, id: string, remove = false) {
  try {
    const { tenantId, userId } = await requireAuthAndTenant(req.headers.get("Authorization"));
    const campaign = await getCampaign(id, tenantId);
    if (campaign.status === "cancelled") {
      throw new MessagingError("Cancelled campaigns cannot be edited.", 409);
    }
    const body = await req.json();
    const result = await db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${id}))`);
      if (remove) {
        const input = z.object({ ids: z.array(z.uuid()).min(1).max(10000) }).parse(body);
        return removeCampaignLeadsFromCampaign(tx, id, tenantId, input.ids);
      }
      const input = campaignLeadSchema.parse(body);
      return addCampaignLeadsToCampaign(tx, id, tenantId, userId, input.contacts);
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    const auth = authenticationError(error);
    if (auth) return auth;
    if (error instanceof z.ZodError) return NextResponse.json({ error: error.issues[0]?.message }, { status: 400 });
    if (error instanceof MessagingError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Could not save recipients." }, { status: 500 });
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return edit(req, (await params).id);
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return edit(req, (await params).id, true);
}
