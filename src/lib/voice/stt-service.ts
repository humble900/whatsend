/**
 * Speech-To-Text (STT) Service
 * 
 * High-performance audio transcription:
 * - Primary: Groq Cloud API (whisper-large-v3-turbo, sub-200ms P95 latency)
 * - Fallback: OpenAI Whisper API (whisper-1)
 */

export interface TranscribeOptions {
  language?: string;
  provider?: "groq" | "openai";
  prompt?: string;
}

export interface TranscribeResult {
  text: string;
  provider: "groq" | "openai";
  language?: string;
  duration?: number;
}

export async function transcribeAudio(
  audioInput: Buffer | string,
  options: TranscribeOptions = {}
): Promise<TranscribeResult> {
  const groqApiKey = process.env.GROQ_API_KEY;
  const openaiApiKey = process.env.OPENAI_API_KEY;

  // Normalize buffer
  let audioBuffer: Buffer;
  if (typeof audioInput === "string") {
    const cleanBase64 = audioInput.replace(/^data:audio\/[\w.+=-]+;base64,/, "").trim();
    audioBuffer = Buffer.from(cleanBase64, "base64");
  } else {
    audioBuffer = audioInput;
  }

  if(audioBuffer.length>20*1024*1024)throw Error("Voice note exceeds 20MB");
  if (audioBuffer.length === 0) {
    throw new Error("Cannot transcribe empty audio buffer.");
  }

  const preferredProvider = options.provider || (groqApiKey ? "groq" : "openai");

  // Try Primary Provider
  if (preferredProvider === "groq" && groqApiKey) {
    try {
      return await transcribeWithGroq(audioBuffer, groqApiKey, options);
    } catch (err) {
      console.warn("Groq STT failed, checking for OpenAI fallback...", err instanceof Error ? err.message : err);
      if (openaiApiKey) {
        return await transcribeWithOpenAI(audioBuffer, openaiApiKey, options);
      }
      throw err;
    }
  }

  // Fallback to OpenAI
  if (openaiApiKey) {
    return await transcribeWithOpenAI(audioBuffer, openaiApiKey, options);
  }

  // If neither key is configured in env, throw a descriptive actionable error
  throw new Error("No Speech-To-Text API key configured. Please set GROQ_API_KEY or OPENAI_API_KEY in your environment.");
}

async function transcribeWithGroq(
  buffer: Buffer,
  apiKey: string,
  options: TranscribeOptions
): Promise<TranscribeResult> {
  const formData = new FormData();
  const fileBlob = new Blob([new Uint8Array(buffer)], { type: "audio/ogg" });
  formData.append("file", fileBlob, "voice-note.ogg");
  formData.append("model", "whisper-large-v3-turbo");
  formData.append("response_format", "verbose_json");
  formData.append("temperature", "0.0");
  if (options.language) formData.append("language", options.language);
  if (options.prompt) formData.append("prompt", options.prompt);

  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    signal:AbortSignal.timeout(30000),
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: formData,
  });

  if (!res.ok) {
    const errorText = await res.text().catch(() => "");
    throw new Error(`Groq Whisper STT API error (${res.status}): ${errorText.slice(0, 200)}`);
  }

  const data = await res.json();
  return {
    text: (data.text || "").trim(),
    provider: "groq",
    language: data.language,
    duration: typeof data.duration === "number" ? data.duration : undefined,
  };
}

async function transcribeWithOpenAI(
  buffer: Buffer,
  apiKey: string,
  options: TranscribeOptions
): Promise<TranscribeResult> {
  const formData = new FormData();
  const fileBlob = new Blob([new Uint8Array(buffer)], { type: "audio/ogg" });
  formData.append("file", fileBlob, "voice-note.ogg");
  formData.append("model", "whisper-1");
  formData.append("response_format", "verbose_json");
  formData.append("temperature", "0.0");
  if (options.language) formData.append("language", options.language);
  if (options.prompt) formData.append("prompt", options.prompt);

  const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    signal:AbortSignal.timeout(30000),
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: formData,
  });

  if (!res.ok) {
    const errorText = await res.text().catch(() => "");
    throw new Error(`OpenAI Whisper STT API error (${res.status}): ${errorText.slice(0, 200)}`);
  }

  const data = await res.json();
  return {
    text: (data.text || "").trim(),
    provider: "openai",
    language: data.language,
    duration: typeof data.duration === "number" ? data.duration : undefined,
  };
}
