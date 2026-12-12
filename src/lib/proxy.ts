import { db } from "../db";
import { proxies } from "../db/schema";
import { eq, and, sql } from "drizzle-orm";

export interface ProxyConfig {
  id: string;
  host: string;
  port: number;
  protocol: string;
  username?: string;
  password?: string;
}

/**
 * Assigns an available, active proxy that is not already paired with another WhatsApp instance.
 * Enforces 1-to-1 proxy-to-account mapping to avoid shared IP bans.
 */
export async function getAndAssignProxy(tenantId: string): Promise<ProxyConfig | null> {
  const availableProxy = await db.query.proxies.findFirst({
    where: and(
      eq(proxies.tenantId, tenantId),
      eq(proxies.isActive, true),
      sql`not exists (select 1 from whatsapp_instances wi where wi.proxy_id = ${proxies.id} and wi.archived_at is null)`,
    ),
  });

  if (!availableProxy) {
    return null;
  }

  return {
    id: availableProxy.id,
    host: availableProxy.ipAddress,
    port: availableProxy.port,
    protocol: "http",
    ...(availableProxy.username && { username: availableProxy.username }),
    ...(availableProxy.password && { password: availableProxy.password }),
  };
}
