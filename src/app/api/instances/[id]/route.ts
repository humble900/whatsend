import { NextResponse } from "next/server";
import { requireAuthAndTenant } from "@/lib/auth";
import { authenticationError } from "@/lib/api-error";
import { evolutionApi, EvolutionError } from "@/lib/evolution";
import { db } from "@/db";
import {
  campaignAccounts,
  contacts,
  messageReceipts,
  messages,
  outboundMessages,
  whatsappInstances,
} from "@/db/schema";
import { eq, and } from "drizzle-orm";
import { z } from "zod";
import { archiveInstance } from "@/lib/instance-health-service";

async function hasInstanceHistory(instanceId: string) {
  const [outbox, msg, contact, account, receipt] = await Promise.all([
    db.query.outboundMessages.findFirst({ where: eq(outboundMessages.instanceId, instanceId), columns: { id: true } }),
    db.query.messages.findFirst({ where: eq(messages.instanceId, instanceId), columns: { id: true } }),
    db.query.contacts.findFirst({ where: eq(contacts.instanceId, instanceId), columns: { id: true } }),
    db.query.campaignAccounts.findFirst({ where: eq(campaignAccounts.instanceId, instanceId), columns: { id: true } }),
    db.query.messageReceipts.findFirst({ where: eq(messageReceipts.instanceId, instanceId), columns: { id: true } }),
  ]);
  return Boolean(outbox || msg || contact || account || receipt);
}

async function update(req: Request, id: string, remove = false) {
  try {
    const { tenantId, role } = await requireAuthAndTenant(req.headers.get("Authorization"));
    if (role !== "admin") return NextResponse.json({ error: "Only admins can change connections." }, { status: 403 });
    const instance = await db.query.whatsappInstances.findFirst({
      where: and(eq(whatsappInstances.id, id), eq(whatsappInstances.tenantId, tenantId)),
    });
    if (!instance) return NextResponse.json({ error: "Connection not found." }, { status: 404 });
    if (remove) {
      try {
        await evolutionApi(
          instance.evolutionServerUrl,
          `/instance/delete/${encodeURIComponent(instance.evolutionInstanceId)}`,
          "DELETE",
        );
      } catch (err) {
        if (!(err instanceof EvolutionError && (err.upstreamStatus === 404 || err.upstreamStatus === 400))) {
          throw err;
        }
      }
      if (await hasInstanceHistory(id)) {
        const reason = instance.statusReason || `Removed while ${instance.status}`;
        await archiveInstance(id, tenantId, reason);
        return NextResponse.json({
          success: true,
          archived: true,
          message: "Connection removed. Historical contacts, inbox chats, and campaign analytics were preserved.",
        });
      }
      await db.delete(whatsappInstances).where(eq(whatsappInstances.id, id));
      return NextResponse.json({ success: true, archived: false });
    } else {
      const body = await req.json();
      if (body.action === "logout") {
        await evolutionApi(
          instance.evolutionServerUrl,
          `/instance/logout/${encodeURIComponent(instance.evolutionInstanceId)}`,
          "DELETE",
        );
        await db
          .update(whatsappInstances)
          .set({
            status: "disconnected",
            statusReason: "Manually disconnected by workspace admin.",
            statusUpdatedAt: new Date(),
            restrictedUntil: null,
          })
          .where(eq(whatsappInstances.id, id));
      } else {
        const values = z
          .object({
            dailyLimit: z.number().int().min(1).max(1000).optional(),
            name: z.string().trim().min(1).max(100).optional(),
            warmupEnabled: z.boolean().optional(),
          })
          .refine((v) => Object.keys(v).length > 0, "Provide settings to update.")
          .parse(body);
        await db.update(whatsappInstances).set(values).where(eq(whatsappInstances.id, id));
      }
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    const auth = authenticationError(error);
    if (auth) return auth;
    return NextResponse.json(
      {
        error:
          error instanceof z.ZodError
            ? error.issues[0]?.message
            : error instanceof Error
              ? error.message
              : "Connection update failed.",
      },
      { status: error instanceof z.ZodError ? 400 : 502 },
    );
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return update(req, (await params).id, true);
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return update(req, (await params).id);
}
