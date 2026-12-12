/**
 * Text-To-Speech (TTS) Service
 * 
 * Synthesizes natural spoken voice audio in WhatsApp's native Opus format:
 * - Uses OpenAI TTS-1 API (response_format: "opus")
 * - Prepared via voice-tuned prompt formatter
 * - Returns base64 string formatted for WhatsApp PTT voice notes
 */

import { formatForVoiceSynthesis } from "./prompt-formatter";

export interface SynthesizeVoiceOptions {
  voiceId?: "alloy" | "echo" | "fable" | "onyx" | "nova" | "shimmer" | string;
  speed?: number; // 0.25 to 4.0
  provider?: "openai" | "cartesia";
}

export interface VoiceSynthesisResult {
  base64Audio: string;
  dataUri: string;
  buffer: Buffer;
  spokenText: string;
  voiceId: string;
}

export async function synthesizeVoiceNote(
  rawText: string,
  options: SynthesizeVoiceOptions = {}
): Promise<VoiceSynthesisResult> {
  const openaiApiKey = process.env.OPENAI_API_KEY;

  if (!openaiApiKey) {
    throw new Error("No OpenAI API key configured. Please set OPENAI_API_KEY in your environment.");
  }

  if(options.provider&&options.provider!=="openai")throw Error("Speech provider is not available");
  if(rawText.length>4000)throw Error("Voice response is too long");
  const voiceId = options.voiceId || "alloy";
  const speed = options.speed || 1.0;

  // Clean the text of markdown, asterisks, URLs, and emojis
  const spokenText = formatForVoiceSynthesis(rawText);

  if (!spokenText.trim()) {
    throw new Error("No speakable text provided for voice note synthesis.");
  }

  const response = await fetch("https://api.openai.com/v1/audio/speech", {
    signal:AbortSignal.timeout(30000),
    method: "POST",
    headers: {
      Authorization: `Bearer ${openaiApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "tts-1",
      input: spokenText,
      voice: voiceId,
      response_format: "opus",
      speed: Math.max(0.25, Math.min(speed, 4.0)),
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(`OpenAI TTS API error (${response.status}): ${errorText.slice(0, 200)}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  const base64Audio = buffer.toString("base64");
  const dataUri = `data:audio/ogg; codecs=opus;base64,${base64Audio}`;

  return {
    base64Audio,
    dataUri,
    buffer,
    spokenText,
    voiceId,
  };
}
