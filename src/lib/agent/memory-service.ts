/**
 * Tri-Layer Contact Memory Service
 * 
 * Manages deterministic profile entity graph facts in PostgreSQL:
 * - Reads user preferences, schedules, VIP contacts, personal details
 * - Automatically extracts new facts during conversations
 */

import { db } from "@/db";
import { contactMemories } from "@/db/schema";
import { and, eq } from "drizzle-orm";

export interface ContactMemoryItem {
  category: string;
  key: string;
  value: string;
  confidenceScore: number;
}

export async function getContactMemories(
  tenantId: string,
  remoteJid: string
): Promise<ContactMemoryItem[]> {
  try {
    const rows = await db.query.contactMemories.findMany({
      where: and(
        eq(contactMemories.tenantId, tenantId),
        eq(contactMemories.remoteJid, remoteJid)
      ),
      columns: {
        category: true,
        key: true,
        value: true,
        confidenceScore: true,
      },
    });
    return rows;
  } catch (error) {
    console.error("Failed to load contact memories:", error);
    return [];
  }
}

export async function saveContactMemory(
  tenantId: string,
  remoteJid: string,
  category: string,
  key: string,
  value: string,
  confidenceScore = 100
): Promise<void> {
  try {
    await db
      .insert(contactMemories)
      .values({
        tenantId,
        remoteJid,
        category: category.toLowerCase().slice(0, 50),
        key: key.toLowerCase().replace(/\s+/g, "_").slice(0, 100),
        value: value.slice(0, 1000),
        confidenceScore,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [contactMemories.tenantId, contactMemories.remoteJid, contactMemories.key],
        set: {
          category: category.toLowerCase().slice(0, 50),
          value: value.slice(0, 1000),
          confidenceScore,
          updatedAt: new Date(),
        },
      });
  } catch (error) {
    throw new Error("Memory could not be saved");
  }
}

/**
 * Fast regex-based rule extractor to capture common facts instantly without extra LLM latency
 */
export async function extractExplicitFacts(
  tenantId: string,
  remoteJid: string,
  text: string
): Promise<void> {
  const trimmed = text.trim();

  // "My name is John" or "Call me Alex"
  const nameMatch = trimmed.match(/(?:my name is|call me|i am)\s+([A-Z][a-z]+)/i);
  if (nameMatch && nameMatch[1]) {
    await saveContactMemory(tenantId, remoteJid, "identity", "preferred_name", nameMatch[1]);
  }

  // "My timezone is EST" / "I'm in London"
  const tzMatch = trimmed.match(/(?:my timezone is|i am in|i live in)\s+([A-Za-z/ _-]+)/i);
  if (tzMatch && tzMatch[1]) {
    await saveContactMemory(tenantId, remoteJid, "schedule", "location_or_timezone", tzMatch[1].trim());
  }

  // "Remember that I am vegetarian" / "Remember I like British Airways"
  const rememberMatch = trimmed.match(/remember(?:\s+that)?\s+(.+)/i);
  if (rememberMatch && rememberMatch[1]) {
    const rawFact = rememberMatch[1].replace(/^(i am|i have|i like|i prefer)\s+/i, "");
    await saveContactMemory(tenantId, remoteJid, "preference", `user_note_${Date.now().toString(36)}`, rawFact.trim());
  }
}

export function formatMemoriesForSystemPrompt(memories: ContactMemoryItem[]): string {
  if (!memories.length) return "";
  const lines = memories.map(m => `- ${m.key}: ${m.value} (${m.category})`);
  return `\nUser Profile & Facts Known About This Contact:\n${lines.join("\n")}\nUse these facts naturally without explicitly quoting the memory system.`;
}
