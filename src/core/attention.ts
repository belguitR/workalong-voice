export const FOLLOW_UP_MS = 8_000;
export const FOLLOW_UP_ALONE_MS = 30_000; // With nobody else in the call, speech is most likely for the bot.

export type Decision =
  | { kind: "ignore" }
  | { kind: "wake" } // Only the name was said.
  | { kind: "stop" }
  | { kind: "ask"; text: string; named: boolean };

// Speech recognition also writes "work along" or "work alone" for the bot's name.
const NAME = String.raw`(?:work|walk)[\s-]?a[\s-]?(?:long|lone|lon)`;
const JOINED = /^workalong?$/i;
const LEAD_IN = String.raw`(?:(?:hey|hi|hello|ok|okay|yo|so|well|um|uh|and|but|right|alright|please|thanks|thank you|listen|yes|yeah|no|now)[\s,.!]+)*`;
const AT_START = new RegExp(String.raw`^\W*(${LEAD_IN})(${NAME})\b(['’]s\b)?\s*([,.!?:;–—-]+|$)?\s*`, "i");
const SET_APART = new RegExp(String.raw`[,.!?;]\s*(?:${LEAD_IN})${NAME}\s*(?:[,.!?;]+\s*|$)`, "i");
const GREETING = /\b(?:hey|hi|hello|ok|okay|yo|listen|please)\b/i;
// "Workalong is broken" talks about the bot; "Workalong, is it broken?" talks to it.
const ABOUT_IT = /^(?:is|was|isn['’]t|wasn['’]t|has|hasn['’]t|had|keeps|kept|looks|seems|sounds|crashed|crashes|needs|does|doesn['’]t|did|didn['’]t|should|would|will|won['’]t|can|can['’]t|could|and|or|gets|got|just|still|always|never|works|worked)\b/i;
const STOP = /^(?:please\s+)?(?:stop|cancel|never\s?mind|be quiet|quiet|shut up|forget (?:it|that)|that['’]s enough|enough)(?:\s+(?:it|that|talking|please|now|thanks|thank you))*\W*$/i;
const ACKNOWLEDGEMENT = /^(?:(?:thanks|thank you|okay|ok|cool|nice|great|perfect|awesome|good|got it|i see|right|all right|alright|mm+|mhm|hm+|uh|um|uh-huh|oh|wow|yeah|yep|yes|no|nope|sure|bye|you|so much|very much)\W*)+$/i;
const YES_OR_NO = /^(?:yeah|yep|yes|no|nope|sure|okay|ok)\b/i;

// Decides whether something said in the call was meant for the bot. Speech counts when it
// addresses the bot by name, or when the person it just answered carries straight on.
export class Attention {
  private followUp: { speakerId: string; from: number; until: number; question: boolean } | undefined;
  private recentlySaid: string[] = [];

  // Call when the bot starts answering someone: they may talk over the answer.
  answering(speakerId: string, now: number) {
    this.followUp = { speakerId, from: now, until: Infinity, question: false };
  }
  // Call when the bot has finished speaking to someone.
  expect(speakerId: string, now: number, question = false, alone = false) {
    const from = this.followUp?.speakerId === speakerId ? this.followUp.from : now;
    this.followUp = { speakerId, from, until: now + (alone ? FOLLOW_UP_ALONE_MS : FOLLOW_UP_MS), question };
  }
  // Remembers the bot's own words, so hearing them back through someone's speakers is not a request.
  said(sentence: string) { this.recentlySaid = [...this.recentlySaid.slice(-7), sentence]; }
  clear() { this.followUp = undefined; }

  // busyWith is the person the bot is currently working for or talking to.
  decide(speakerId: string, transcript: string, startedAt: number, otherNames: string[] = [], busyWith?: string): Decision {
    const text = transcript.trim();
    if (!/[a-z0-9]/i.test(text) || this.isEcho(text)) return { kind: "ignore" };
    const addressed = withoutName(text);
    if (addressed !== undefined) {
      if (!/[a-z0-9]/i.test(addressed)) return { kind: "wake" };
      if (STOP.test(addressed)) return { kind: "stop" };
      return ACKNOWLEDGEMENT.test(addressed) ? { kind: "ignore" } : { kind: "ask", text: addressed, named: true };
    }
    if (busyWith === speakerId && STOP.test(text)) return { kind: "stop" };
    const followUp = this.followUp;
    if (!followUp) return { kind: "ignore" };
    if (followUp.speakerId !== speakerId) {
      // Someone else joined in, so people are probably talking to each other now.
      if (startedAt >= followUp.from) this.clear();
      return { kind: "ignore" };
    }
    if (startedAt < followUp.from || startedAt > followUp.until || !isRequest(text, otherNames, followUp.question)) return { kind: "ignore" };
    return { kind: "ask", text, named: false };
  }

  private isEcho(text: string): boolean {
    const heard = wordsOf(text);
    if (heard.length < 3) return false;
    const said = ` ${wordsOf(this.recentlySaid.join(" ")).join(" ")} `;
    const run = Math.max(3, Math.ceil(heard.length * 0.6));
    for (let at = 0; at + run <= heard.length; at++) if (said.includes(` ${heard.slice(at, at + run).join(" ")} `)) return true;
    return false;
  }
}

// False for thanks, "okay" and words aimed at another person.
export function isRequest(text: string, otherNames: string[], answersQuestion = false): boolean {
  if (!/[a-z0-9]/i.test(text) || addressesSomeoneElse(text, otherNames)) return false;
  return !ACKNOWLEDGEMENT.test(text) || (answersQuestion && YES_OR_NO.test(text));
}

const wordsOf = (text: string) => text.toLowerCase().match(/[a-z0-9']+/g) ?? [];

// Returns the request without the bot's name, or undefined if the bot is not being addressed.
function withoutName(text: string): string | undefined {
  const start = AT_START.exec(text);
  if (start && !start[3]) {
    const [matched, leadIn, name, , punctuation] = start;
    const rest = text.slice(matched.length).trim();
    if (!rest && /\b(?:thanks|thank you)\b/i.test(leadIn)) return leadIn;
    const clearlyCalled = Boolean(punctuation) || GREETING.test(leadIn);
    if (clearlyCalled || (JOINED.test(name) && (!ABOUT_IT.test(rest) || rest.endsWith("?")))) return rest;
  }
  const apart = SET_APART.exec(text);
  if (!apart) return undefined;
  const before = text.slice(0, apart.index).trim(), after = text.slice(apart.index + apart[0].length).trim();
  return [before, after].filter(Boolean).join(", ") + (!after && text.endsWith("?") ? "?" : "");
}

function addressesSomeoneElse(text: string, names: string[]): boolean {
  return names.some(name => {
    const first = name.trim().split(/\s+/)[0]?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!first || first.length < 2) return false;
    return new RegExp(String.raw`^\W*(?:(?:hey|hi|so|ok|okay|yo)[\s,]+)?${first}\b|,\s*${first}\W*$`, "iu").test(text);
  });
}
