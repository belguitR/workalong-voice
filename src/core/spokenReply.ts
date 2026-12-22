import type { Reply } from "./types.js";

// Codex speaks first, then may add exact paths or code that only belong in the text chat.
export const CHAT_MARKER = "[[CHAT]]";
export const SKIP_MARKER = "[[SKIP]]";
const NO_TEXT = "Codex finished without a reply.";

export function parseReply(raw: string): Reply {
  const output = raw.trim();
  if (output.startsWith(SKIP_MARKER)) return { text: "", speechText: "", ignored: true };
  const [spoken, ...rest] = output.split(CHAT_MARKER);
  const speechText = spoken.trim();
  const chat = rest.join(" ").trim();
  const text = [speechText, chat].filter(Boolean).join("\n") || NO_TEXT;
  return { text, speechText: speechText || (chat ? "I put the details in the chat." : NO_TEXT) };
}

// Cuts streamed text into sentences so speaking can start before the reply is finished.
export class SentenceStream {
  private buffer = "";
  private done = false;

  push(delta: string): string[] {
    if (this.done) return [];
    this.buffer += delta;
    const marker = this.buffer.indexOf("[[");
    if (marker >= 0) {
      const spoken = this.buffer.slice(0, marker);
      this.done = true;
      this.buffer = "";
      return split(spoken + "\n").sentences;
    }
    // A lone "[" at the end may be the start of a marker, so it stays in the buffer.
    const { sentences, rest } = split(this.buffer);
    this.buffer = rest;
    return sentences;
  }
}

function split(text: string): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?]["')\]]*\s+(?=["'(]?[A-Z0-9])|\n+/g)) {
    const end = match.index + match[0].length;
    const sentence = text.slice(start, end).trim();
    // Very short pieces such as "No." sound better joined to what follows.
    if (sentence.length < 12 && !match[0].includes("\n")) continue;
    if (sentence) sentences.push(sentence);
    start = end;
  }
  return { sentences, rest: text.slice(start) };
}
