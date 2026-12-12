import {messageContext} from "../evolution-message-content";
/**
 * Group Participation Rules Engine
 * 
 * Enforces intelligent boundaries for WhatsApp Groups:
 * - Prevents the bot from spamming groups on ordinary member chatter
 * - Triggers ONLY when:
 *   1. The bot's phone number is explicitly @mentioned in contextInfo.mentionedJid
 *   2. A member quotes or replies to a previous message from the bot
 *   3. The message text explicitly addresses the bot (e.g. "@whatsend", "whatsend")
 */

export interface GroupEvaluationContext {
  isGroup: boolean;
  isAudio?: boolean;
  botAliases?: string[];
  verifiedBotReply?: boolean;
  botPhoneNumber: string | null;
  messageText: string;
  rawContent: any;
  rawKey: any;
}

export function shouldParticipateInGroup(ctx: GroupEvaluationContext): {
  shouldRespond: boolean;
  reason?: string;
  cleanedText: string;
} {
  // If this is a direct 1-on-1 private chat, always respond
  if (!ctx.isGroup) {
    return { shouldRespond: true, cleanedText: ctx.messageText };
  }

  const { botPhoneNumber, messageText, rawContent } = ctx;
  const botJid = botPhoneNumber ? `${botPhoneNumber.replace(/\D/g, "")}@s.whatsapp.net` : null;

  // 1. Check if bot JID is in mentionedJid array
  const contextInfo = messageContext(rawContent);

  const mentionedJids: string[] = Array.isArray(contextInfo?.mentionedJid)
    ? contextInfo.mentionedJid
    : [];

  const normalize=(id:string)=>id.replace(/:\d+@/,'@');
  const aliases=new Set([...(ctx.botAliases||[]),...(botJid?[botJid]:[])].map(normalize));
  if (mentionedJids.some(jid=>typeof jid==='string'&&aliases.has(normalize(jid)))) {
    // Remove the @mention prefix from text for clean prompt processing
    const cleaned = messageText.replace(new RegExp(`@${(botPhoneNumber||" ").replace(/\D/g,"")}(?!\\d)`, "g"), "").trim();
    return { shouldRespond: true, reason: "explicit_jid_mention", cleanedText: cleaned };
  }

  // 2. Check if this is a quote/reply to the bot's previous message
  const quotedParticipant = contextInfo?.participant;
  if (ctx.verifiedBotReply===true) {
    return { shouldRespond: true, reason: "quoted_bot_reply", cleanedText: messageText };
  }

  if(/(?:^|\s)@(?:whatsend|assistant)\b/i.test(messageText)){
    return {shouldRespond:true,reason:'explicit_name_mention',cleanedText:messageText.replace(/@(?:whatsend|assistant)\b/ig,'').trim()||messageText};
  }

  // 3. Check for bot name invocation ("@whatsend", "whatsend", "hey whatsend")
  const namePattern = ctx.isAudio
    ? /^(?:(?:hey|hi|okay)\s+)?(?:whatsend|watsend|what['’]?s?\s+send|whats\s+end|assistant)\b/i
    : /^(?:@?whatsend|@?assistant|hey\s+whatsend)\b/i;
  if (namePattern.test(messageText.trim())) {
    const cleaned = messageText.trim().replace(namePattern, "").replace(/^[,\s:]+/, "").trim();
    return { shouldRespond: true, reason: "name_invocation", cleanedText: cleaned || messageText };
  }

  // Otherwise, group message is ignored to prevent chatter spam
  return { shouldRespond: false, cleanedText: messageText };
}
