import { pgTable, uuid, text, varchar, timestamp, jsonb, boolean, integer, index, uniqueIndex } from "drizzle-orm/pg-core";
import { tenants, whatsappInstances } from "./schema";

// 1. Agent Voice & AI Settings (Per instance/tenant configuration)
export const agentVoiceSettings = pgTable("agent_voice_settings", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  instanceId: uuid("instance_id").notNull().references(() => whatsappInstances.id, { onDelete: "cascade" }),
  aiEnabled: boolean("ai_enabled").default(false).notNull(),
  directRepliesEnabled:boolean("direct_replies_enabled").default(false).notNull(),
  dailyReplyLimit:integer("daily_reply_limit").default(200).notNull(),
  knowledgeText:text("knowledge_text").default("").notNull(),
  activatedAt: timestamp("activated_at",{withTimezone:true}),
  voiceEnabled: boolean("voice_enabled").default(true).notNull(),
  systemPrompt: text("system_prompt").default("You are Whatsend Assistant, an intelligent, helpful, and highly capable WhatsApp personal executive assistant. You have extensive general knowledge, assist with planning, reminders, tasks, and communications, and speak with a warm, natural, and concise tone.").notNull(),
  voiceId: text("voice_id").default("alloy").notNull(), // alloy, echo, fable, onyx, nova, shimmer
  ttsProvider: text("tts_provider").default("openai").notNull(), // openai, cartesia
  sttProvider: text("stt_provider").default("groq").notNull(),   // groq, openai
  allowedGroupJids: jsonb("allowed_group_jids").$type<string[]>().default([]).notNull(),
  voiceMode: text("voice_mode").default("adaptive").notNull(),
  responseSpeed: text("response_speed").default("normal").notNull(),
  dualReplyTextAndVoice: boolean("dual_reply_text_and_voice").default(false).notNull(),
  autoTranscribeIncomingVoice: boolean("auto_transcribe_incoming_voice").default(true).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex("idx_agent_voice_instance").on(table.tenantId, table.instanceId),
  index("idx_agent_voice_tenant").on(table.tenantId),
]);

// 2. Persistent Scheduled Agent Tasks & Reminders (BullMQ Heartbeat)
export const agentTasks = pgTable("agent_tasks", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  instanceId: uuid("instance_id").notNull().references(() => whatsappInstances.id, { onDelete: "cascade" }),
  remoteJid: varchar("remote_jid", { length: 50 }).notNull(),
  taskType: varchar("task_type", { length: 50 }).notNull(), // 'reminder' | 'briefing' | 'followup' | 'watcher'
  prompt: text("prompt").notNull(),
  triggerAt: timestamp("trigger_at", { withTimezone: true }).notNull(),
  sourceId: text("source_id"),
  cronExpression: varchar("cron_expression", { length: 100 }), // e.g. '0 7 * * 1-5'
  status: varchar("status", { length: 30 }).default("pending").notNull(), // 'pending' | 'completed' | 'cancelled' | 'failed'
  retryCount: integer("retry_count").default(0).notNull(),
  metadata: jsonb("metadata").default({}).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex("agent_task_source").on(table.tenantId,table.instanceId,table.remoteJid,table.sourceId),
  index("idx_agent_tasks_trigger").on(table.status, table.triggerAt),
  index("idx_agent_tasks_tenant_instance").on(table.tenantId, table.instanceId),
  index("idx_agent_tasks_remote_jid").on(table.remoteJid),
]);

// 3. Tri-Layer Structured Contact Memories (Profile Entity Facts)
export const contactMemories = pgTable("contact_memories", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  remoteJid: varchar("remote_jid", { length: 50 }).notNull(),
  category: varchar("category", { length: 50 }).notNull(), // 'identity' | 'preference' | 'schedule' | 'family' | 'work'
  key: varchar("key", { length: 100 }).notNull(),          // e.g. 'preferred_name', 'timezone', 'dietary'
  value: text("value").notNull(),                          // e.g. 'Alex', 'Europe/London', 'Gluten-free'
  confidenceScore: integer("confidence_score").default(100).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex("idx_contact_memories_unique").on(table.tenantId, table.remoteJid, table.key),
  index("idx_contact_memories_remote_jid").on(table.remoteJid),
]);

// 4. Pending Actions Gate (Two-Tier Safety Gate)
export const pendingActions = pgTable("pending_actions", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  instanceId: uuid("instance_id").notNull().references(() => whatsappInstances.id, { onDelete: "cascade" }),
  remoteJid: varchar("remote_jid", { length: 50 }).notNull(),
  actionType: varchar("action_type", { length: 60 }).notNull(), // 'send_email' | 'schedule_campaign' | 'cancel_meeting'
  summaryText: text("summary_text").notNull(),
  payload: jsonb("payload").notNull(),
  status: varchar("status", { length: 30 }).default("waiting_approval").notNull(), // 'waiting_approval' | 'approved' | 'rejected' | 'expired'
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("idx_pending_actions_lookup").on(table.status, table.expiresAt),
  index("idx_pending_actions_remote_jid").on(table.remoteJid),
]);

// 5. Agent Activity & Audit Logs
export const agentActivityLogs = pgTable("agent_activity_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  instanceId: uuid("instance_id").notNull().references(() => whatsappInstances.id, { onDelete: "cascade" }),
  remoteJid: varchar("remote_jid", { length: 50 }).notNull(),
  eventType: varchar("event_type", { length: 50 }).notNull(), // 'voice_transcribed' | 'reasoning' | 'voice_synthesized' | 'action_gate' | 'human_handover' | 'task_scheduled'
  summary: text("summary").notNull(),
  details: jsonb("details").default({}).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("idx_agent_logs_tenant_instance").on(table.tenantId, table.instanceId, table.createdAt),
  index("idx_agent_logs_remote_jid").on(table.remoteJid),
]);


export const agentInboxJobs = pgTable("agent_inbox_jobs", {
 id:uuid("id").defaultRandom().primaryKey(),
 tenantId:uuid("tenant_id").notNull().references(()=>tenants.id,{onDelete:"cascade"}),
 instanceId:uuid("instance_id").notNull().references(()=>whatsappInstances.id,{onDelete:"cascade"}),
 remoteJid:varchar("remote_jid",{length:50}).notNull(),
 sourceId:text("source_id").notNull(),context:jsonb("context").notNull(),
 status:text("status").default("pending").notNull(),attempts:integer("attempts").default(0).notNull(),
 leaseUntil:timestamp("lease_until",{withTimezone:true}),lastError:text("last_error"),
 createdAt:timestamp("created_at",{withTimezone:true}).defaultNow().notNull(),
 updatedAt:timestamp("updated_at",{withTimezone:true}).defaultNow().notNull(),
},t=>[uniqueIndex("agent_inbox_source").on(t.tenantId,t.instanceId,t.remoteJid,t.sourceId)]);

export const agentConversationState=pgTable('agent_conversation_state',{
 id:uuid('id').defaultRandom().primaryKey(),tenantId:uuid('tenant_id').notNull().references(()=>tenants.id,{onDelete:'cascade'}),
 instanceId:uuid('instance_id').notNull().references(()=>whatsappInstances.id,{onDelete:'cascade'}),remoteJid:varchar('remote_jid',{length:50}).notNull(),
 pausedUntil:timestamp('paused_until',{withTimezone:true}),updatedAt:timestamp('updated_at',{withTimezone:true}).defaultNow().notNull(),
},t=>[uniqueIndex('agent_conversation_scope').on(t.tenantId,t.instanceId,t.remoteJid)]);
