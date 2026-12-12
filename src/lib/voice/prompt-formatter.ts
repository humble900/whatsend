/**
 * Voice-Tuned Prompt Formatter
 * 
 * Prepares LLM text output for natural speech synthesis:
 * - Strips Markdown asterisks, headers, bullets, and tables
 * - Removes raw URLs and file paths
 * - Removes visual emojis that TTS engines read awkwardly
 * - Inserts natural conversational punctuation for smooth cadence
 */
export function formatForVoiceSynthesis(rawText: string, maxWords = 150): string {
  if (!rawText || typeof rawText !== "string") return "";

  let cleaned = rawText;

  // 1. Remove markdown code blocks and inline code
  cleaned = cleaned.replace(/```[\s\S]*?```/g, " ");
  cleaned = cleaned.replace(/`([^`]+)`/g, "$1");

  // 2. Remove markdown images and links: [Text](url) -> Text
  cleaned = cleaned.replace(/!\[.*?\]\(.*?\)/g, " ");
  cleaned = cleaned.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  cleaned = cleaned.replace(/https?:\/\/\S+/gi, " ");

  // 3. Remove markdown headers, bold, italics, strikethrough
  cleaned = cleaned.replace(/^#+\s+/gm, "");
  cleaned = cleaned.replace(/(\*\*|__)(.*?)\1/g, "$2");
  cleaned = cleaned.replace(/(\*|_)(.*?)\1/g, "$2");
  cleaned = cleaned.replace(/~~(.*?)~~/g, "$1");

  // 4. Remove markdown bullet points and blockquotes
  cleaned = cleaned.replace(/^[\s]*[-*+]\s+/gm, "");
  cleaned = cleaned.replace(/^[\s]*\d+\.\s+/gm, "");
  cleaned = cleaned.replace(/^>\s+/gm, "");

  // 5. Remove tables (| col | col |)
  cleaned = cleaned.replace(/^\|.*\|$/gm, "");

  // 6. Remove common visual emojis (e.g. 🤖, ⚠️, ✅, ❌, 📅, 🚀, etc.)
  cleaned = cleaned.replace(/[\u{1F300}-\u{1F6FF}\u{1F900}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, "");

  // 7. Clean up whitespace and line breaks into spoken pauses
  cleaned = cleaned.replace(/\n+/g, ". ");
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  cleaned = cleaned.replace(/\.{2,}/g, ".");
  cleaned = cleaned.replace(/\.\s*\./g, ".");

  // 8. Word limit guard to prevent runaway 10-minute audio memos
  const words = cleaned.split(/\s+/);
  if (words.length > maxWords) {
    cleaned = words.slice(0, maxWords).join(" ") + "... Let me know if you would like me to explain more.";
  }

  return cleaned;
}
