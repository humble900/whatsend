import { evolutionApi, getEvolutionState } from "@/lib/evolution";
import { authenticationError } from "@/lib/api-error";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { whatsappInstances } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import { requireAuthAndTenant } from "@/lib/auth";
import { classifyDisconnectSignal } from "@/lib/instance-health";
import { recordInstanceHealth } from "@/lib/instance-health-service";

/**
 * GET /api/instances/[id]/status
 * Polls Evolution API directly to check real-time connection status.
 * Distinguishes connected, connecting, banned, restricted, and disconnected states.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { tenantId } = await requireAuthAndTenant(req.headers.get("Authorization"));
    const { id: instanceId } = await params;

    const instance = await db.query.whatsappInstances.findFirst({
      where: and(eq(whatsappInstances.id, instanceId), eq(whatsappInstances.tenantId, tenantId)),
    });

    if (!instance) return NextResponse.json({ error: "Instance not found" }, { status: 404 });

    let connectionStatus = "unknown";
    let profileName: string | null = null;
    let profilePicUrl: string | null = null;
    let ownerJid: string | null = null;
    let phoneNumber: string | null = null;
    let disconnectionReasonCode: unknown = null;
    let disconnectionObject: unknown = null;

    try {
      connectionStatus = await getEvolutionState(instance.evolutionServerUrl, instance.evolutionInstanceId);

      // Fetch instance info for profile data + phone number + disconnect diagnostics
      const infoData = await evolutionApi(
        instance.evolutionServerUrl,
        `/instance/fetchInstances?instanceName=${encodeURIComponent(instance.evolutionInstanceId)}`,
      );
      const instanceInfo = Array.isArray(infoData) ? infoData[0] : infoData;
      if (instanceInfo) {
        ownerJid = instanceInfo.ownerJid || null;
        profileName = instanceInfo.profileName || null;
        profilePicUrl = instanceInfo.profilePicUrl || null;
        disconnectionReasonCode = instanceInfo.disconnectionReasonCode ?? null;
        disconnectionObject = instanceInfo.disconnectionObject ?? null;
        if (ownerJid) {
          phoneNumber = ownerJid.split("@")[0].split(":")[0];
        }
      }
    } catch {
      return NextResponse.json(
        {
          error: "WhatsApp provider is unavailable. Last known state has been preserved.",
          status: instance.status,
          statusReason: instance.statusReason ?? null,
          restrictedUntil: instance.restrictedUntil ?? null,
        },
        { status: 502 },
      );
    }

    const health = classifyDisconnectSignal({
      state: connectionStatus,
      disconnectionReasonCode,
      disconnectionObject,
    });
    const restrictedUntil = health.cooldownMs ? new Date(Date.now() + health.cooldownMs) : null;

    const preserveRestricted =
      health.status === "disconnected" &&
      !health.reason &&
      instance.status === "restricted" &&
      Boolean(instance.restrictedUntil && instance.restrictedUntil.getTime() > Date.now());

    const effectiveStatus = preserveRestricted ? "restricted" : health.status;
    const effectiveReason = preserveRestricted ? instance.statusReason : health.reason;
    const effectiveRestrictedUntil = preserveRestricted ? instance.restrictedUntil : restrictedUntil;

    if (
      effectiveStatus !== instance.status ||
      effectiveReason !== instance.statusReason ||
      (phoneNumber && phoneNumber !== instance.phoneNumber)
    ) {
      await recordInstanceHealth(instanceId, tenantId, {
        status: effectiveStatus,
        reason: effectiveReason,
        restrictedUntil: effectiveRestrictedUntil,
        phoneNumber: effectiveStatus === "connected" ? phoneNumber : null,
      });
    }

    return NextResponse.json({
      status: effectiveStatus,
      evolutionStatus: connectionStatus,
      statusReason: effectiveReason,
      restrictedUntil: effectiveRestrictedUntil,
      profileName,
      profilePicUrl,
      phoneNumber,
    });
  } catch (error: any) {
    const authFailure = authenticationError(error);
    if (authFailure) return authFailure;
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
