/**
 * Autonomous Proactive Task & Reminder Scheduler
 * 
 * Manages scheduled tasks, reminders, and proactive briefings:
 * - Natural time parsing ("in 15 minutes", "tomorrow at 9am")
 * - BullMQ delayed queue integration
 * - Proactive push message dispatch via WhatsApp Evolution API
 */

import { db } from "@/db";
import { agentTasks, whatsappInstances,agentVoiceSettings } from "@/db/schema";
import { and, eq, lte,sql } from "drizzle-orm";
import { enqueueAgentTask } from "@/lib/queue";
import {deliverAgentMessage} from "./delivery";

export interface CreateReminderInput {
  tenantId: string;
  instanceId: string;
  remoteJid: string;
  prompt: string;
  triggerAt: Date;
  taskType?: "reminder" | "briefing" | "followup";
  sourceId?:string;
  metadata?: Record<string, unknown>;
}

export async function scheduleAgentReminder(
  input: CreateReminderInput
): Promise<{ taskId: string; triggerAt: Date; delayMs: number }> {
  const triggerAt = input.triggerAt;
  if(!Number.isFinite(triggerAt.getTime())||triggerAt.getTime()<=Date.now()||triggerAt.getTime()>Date.now()+366*86400000)throw Error('Choose a reminder within the next year');
  if(input.remoteJid.endsWith('@g.us'))throw Error('Group reminders are not enabled');
  if(input.sourceId){const existing=await db.query.agentTasks.findFirst({where:and(eq(agentTasks.tenantId,input.tenantId),eq(agentTasks.instanceId,input.instanceId),eq(agentTasks.remoteJid,input.remoteJid),eq(agentTasks.sourceId,input.sourceId))});if(existing)return {taskId:existing.id,triggerAt:existing.triggerAt,delayMs:Math.max(0,existing.triggerAt.getTime()-Date.now())};}
  const now = Date.now();
  const delayMs = Math.max(0, triggerAt.getTime() - now);

  const [task] = await db
    .insert(agentTasks)
    .values({
      sourceId: input.sourceId,
      tenantId: input.tenantId,
      instanceId: input.instanceId,
      remoteJid: input.remoteJid,
      taskType: input.taskType || "reminder",
      prompt: input.prompt,
      triggerAt,
      status: "pending",
      metadata: input.metadata || {},
    })
    .returning();

  // Enqueue delayed job with BullMQ
  await enqueueAgentTask(task.id, delayMs);

  return {
    taskId: task.id,
    triggerAt,
    delayMs,
  };
}

/**
 * Natural language relative duration parser:
 * e.g. "in 5 minutes", "in 1 hour", "in 30 mins", "in 2 days"
 */
export function parseRelativeTimeToDate(text: string): Date | null {
  const match = text.match(/in\s+(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)/i);
  if (!match) return null;

  const count = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();

  let msToAdd = 0;
  if (unit.startsWith("m")) {
    msToAdd = count * 60 * 1000;
  } else if (unit.startsWith("h")) {
    msToAdd = count * 60 * 60 * 1000;
  } else if (unit.startsWith("d")) {
    msToAdd = count * 24 * 60 * 60 * 1000;
  }

  if (msToAdd > 0) {
    return new Date(Date.now() + msToAdd);
  }

  return null;
}

/**
 * Executes a due proactive task and pushes the WhatsApp message
 */
export async function executeAgentTask(taskId: string): Promise<boolean> {
  if(process.env.AGENT_RUNTIME_ENABLED!=='true')return false;
  const [task]=await db.update(agentTasks).set({status:'processing',updatedAt:new Date()}).where(and(eq(agentTasks.id,taskId),eq(agentTasks.status,'pending'),lte(agentTasks.triggerAt,new Date()))).returning();
  if(!task)return false;
  const settings=await db.query.agentVoiceSettings.findFirst({where:and(eq(agentVoiceSettings.tenantId,task.tenantId),eq(agentVoiceSettings.instanceId,task.instanceId))});
  if(!settings?.aiEnabled||!settings.activatedAt){await db.update(agentTasks).set({status:'cancelled',updatedAt:new Date()}).where(eq(agentTasks.id,taskId));return false;}

  const instance = await db.query.whatsappInstances.findFirst({
    where: and(
      eq(whatsappInstances.id, task.instanceId),
      eq(whatsappInstances.tenantId, task.tenantId)
    ),
  });

  if (!instance || instance.status !== "connected") {
    console.warn(`Instance ${task.instanceId} not connected for task ${taskId}`);
    await db.update(agentTasks).set({status:'pending',updatedAt:new Date()}).where(eq(agentTasks.id,task.id));
    throw Error('Reminder account disconnected');
  }

  const reminderText = `🔔 *Reminder:* ${task.prompt}`;

  try {
    await deliverAgentMessage({tenantId:task.tenantId,instanceId:task.instanceId,remoteJid:task.remoteJid,requestKey:`agent-reminder:${task.id}`,payload:{type:'text',text:reminderText}});

    await db
      .update(agentTasks)
      .set({ status: "completed", updatedAt: new Date() })
      .where(eq(agentTasks.id, task.id));

    return true;
  } catch (err) {
    console.error(`Failed to dispatch proactive task ${taskId}:`, err);
    await db
      .update(agentTasks)
      .set({
        status: task.retryCount>=2?"failed":"pending",
        retryCount: task.retryCount + 1,
        updatedAt: new Date(),
      })
      .where(eq(agentTasks.id, task.id));
    throw new Error("Reminder delivery requires retry or reconciliation");
  }
}

/**
 * Sweeps and recovers any pending tasks that are due (used in worker heartbeat)
 */
export async function sweepDueAgentTasks(): Promise<number> {
  if(process.env.AGENT_RUNTIME_ENABLED!=='true')return 0;
  try {
    await db.update(agentTasks).set({status:'pending',updatedAt:new Date()}).where(and(eq(agentTasks.status,'processing'),lte(agentTasks.updatedAt,new Date(Date.now()-300000))));
    const dueTasks = await db.query.agentTasks.findMany({
      where: and(
        eq(agentTasks.status, "pending"),
        lte(agentTasks.triggerAt, new Date())
      ),
      limit: 50,
    });

    let executed = 0;
    for (const task of dueTasks) {
      const ok = await executeAgentTask(task.id).catch(()=>false);
      if (ok) executed++;
    }
    return executed;
  } catch (err) {
    console.error("Agent task sweep failed:", err);
    return 0;
  }
}
