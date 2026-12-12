import test from "node:test";
import assert from "node:assert/strict";
import { formatForVoiceSynthesis } from "../src/lib/voice/prompt-formatter";
import { parseRelativeTimeToDate } from "../src/lib/agent/proactive-scheduler";
import { formatMemoriesForSystemPrompt } from "../src/lib/agent/memory-service";

test("formatForVoiceSynthesis strips markdown, raw links, and visual emojis", () => {
  const input = `### Hello there! 🤖
Here is your **scheduled briefing**:
* Meeting with [Sarah](https://zoom.us/j/123456) at 2pm 📅
* Review \`src/worker.ts\` code diff 🚀
Please visit https://whatsend.com for more info!`;

  const spoken = formatForVoiceSynthesis(input);

  // Must not have markdown symbols
  assert.ok(!spoken.includes("###"), "Markdown headers must be stripped");
  assert.ok(!spoken.includes("**"), "Bold asterisks must be stripped");
  assert.ok(!spoken.includes("`"), "Inline code backticks must be stripped");
  assert.ok(!spoken.includes("https://"), "Raw URLs must be stripped for natural speech");
  assert.ok(!spoken.includes("🤖"), "Emojis must be stripped for natural TTS");
  assert.ok(!spoken.includes("📅"), "Calendar emoji must be stripped");
  assert.ok(spoken.includes("Sarah at 2pm"), "Content text must remain intact");
});

test("parseRelativeTimeToDate handles minutes, hours, and days accurately", () => {
  const before = Date.now();
  
  const inTenMins = parseRelativeTimeToDate("remind me in 10 minutes to call John");
  assert.ok(inTenMins instanceof Date);
  const diffMins = (inTenMins.getTime() - before) / (60 * 1000);
  assert.ok(diffMins >= 9.9 && diffMins <= 10.1, `Expected ~10 mins diff, got ${diffMins}`);

  const inTwoHours = parseRelativeTimeToDate("please alert me in 2 hours");
  assert.ok(inTwoHours instanceof Date);
  const diffHours = (inTwoHours.getTime() - before) / (60 * 60 * 1000);
  assert.ok(diffHours >= 1.9 && diffHours <= 2.1, `Expected ~2 hours diff, got ${diffHours}`);

  const invalid = parseRelativeTimeToDate("call me tomorrow maybe");
  assert.strictEqual(invalid, null);
});

test("formatMemoriesForSystemPrompt builds deterministic context", () => {
  const memories = [
    { category: "identity", key: "preferred_name", value: "Alexander", confidenceScore: 100 },
    { category: "preference", key: "dietary", value: "Gluten-Free", confidenceScore: 100 },
  ];

  const context = formatMemoriesForSystemPrompt(memories);
  assert.ok(context.includes("preferred_name: Alexander"));
  assert.ok(context.includes("dietary: Gluten-Free"));
});

test("shouldParticipateInGroup correctly enforces group participation boundaries", async () => {
  const { shouldParticipateInGroup } = await import("../src/lib/agent/group-participation");

  // 1. Direct chat: always responds
  const direct = shouldParticipateInGroup({
    isGroup: false,
    botPhoneNumber: "15551234567",
    messageText: "Hello there",
    rawContent: {},
    rawKey: {},
  });
  assert.strictEqual(direct.shouldRespond, true);

  // 2. Group chat with random chatter: silently ignores
  const groupIgnored = shouldParticipateInGroup({
    isGroup: true,
    botPhoneNumber: "15551234567",
    messageText: "Hey anyone going for lunch?",
    rawContent: {},
    rawKey: {},
  });
  assert.strictEqual(groupIgnored.shouldRespond, false);

  // 3. Group chat with explicit mention in mentionedJid
  const groupMentioned = shouldParticipateInGroup({
    isGroup: true,
    botPhoneNumber: "15551234567",
    messageText: "@15551234567 what is the revenue today?",
    rawContent: {
      extendedTextMessage: {
        contextInfo: {
          mentionedJid: ["15551234567@s.whatsapp.net"],
        },
      },
    },
    rawKey: {},
  });
  assert.strictEqual(groupMentioned.shouldRespond, true);
  assert.strictEqual(groupMentioned.reason, "explicit_jid_mention");
  assert.ok(groupMentioned.cleanedText.includes("what is the revenue today?"));

  // 4. Group chat invoking bot name
  const groupName = shouldParticipateInGroup({
    isGroup: true,
    botPhoneNumber: "15551234567",
    messageText: "Whatsend please summarize this thread",
    rawContent: {},
    rawKey: {},
  });
  assert.strictEqual(groupName.shouldRespond, true);
  assert.strictEqual(groupName.reason, "name_invocation");
  assert.ok(groupName.cleanedText.includes("summarize this thread"));
});

test("isHumanHandoffRequested detects handover requests accurately", async () => {
  const { isHumanHandoffRequested } = await import("../src/lib/agent/human-handover");

  assert.strictEqual(isHumanHandoffRequested("I need to speak to a human please"), true);
  assert.strictEqual(isHumanHandoffRequested("Transfer me to an agent"), true);
  assert.strictEqual(isHumanHandoffRequested("talk to support"), true);
  assert.strictEqual(isHumanHandoffRequested("Can I talk with someone real?"), true);

  // Negative tests
  assert.strictEqual(isHumanHandoffRequested("What is human anatomy?"), false);
  assert.strictEqual(isHumanHandoffRequested("Remind me to call John tomorrow"), false);
});

