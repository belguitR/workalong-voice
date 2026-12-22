// Decides whether a spoken or typed request asks for project files to change.
// A match grants write access, so anything unclear must return false (read-only).

const EDIT_VERB = /^(edit|change|modify|update|fix|implement|add|remove|delete|refactor|write|create)\s+(.+)$/;
const AUTHORING_VERB = /^(write|create)$/;
const ASK = "(?:please|(?:can|could|would|will) you|i want you to|i need you to|i would like you to|i'd like you to|let's)";
const ASK_PREFIX = new RegExp(`^${ASK}\\b\\s*`);
const INNER_ASK = new RegExp(`(\\S+)\\s+(?=${ASK}\\s)`, "g");
const FILLER_PREFIX = /^(?:hey|hi|hello|ok|okay|alright|so|well|now|um|uh|yes|yeah|bot|codex|just|also|maybe|possibly|quickly|kindly|then|and)\b\s*/;
const QUESTION_WORD = /^(?:how|what|why|where|which|when|who|if|whether|that)$/;
const INFORMATION_REQUEST = /^(?:what|what's|why|how|where|where's|who|which|is|are|does|do|did|should|explain|tell|describe|show|summarize|list|give|read|compare)\b/;
const INSPECT_VERB = /^(?:look|check|find|open|go|investigate|review|run|see)\b/;
const NO_EDITS = /\b(?:don't|do not|without|never)\s+(?:edit|editing|change|changing|modify|modifying|touch|touching|update|updating|write|writing)\b.*\b(?:anything|files?|code|project)\b/;

// "Write me a summary" wants words back, not a file. "Write a summary page" wants a file.
const PROSE = /^(?:summary|summaries|explanation|overview|description|list|recap|report|poem|story|joke|song|haiku|email|message|reply|answer|plan|outline|paragraph|sentence|notes?|breakdown|comparison|review|example)$/;
const NOUN_PHRASE_END = /\s+(?:of|for|about|on|that|which|in|into|to|with|from|called|named|explaining|describing)\s+/;
const FILE_DESTINATION = /\binto\s+\S|\b(?:in|to) (?:a|a new|the new) (?:\S+ )?file\b/;

export function isEditRequest(text: string): boolean {
  const normalized = text.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\bgo ahead and\b/g, "please").trim();
  if (NO_EDITS.test(normalized)) return false;
  // Keep dots inside file names such as router.ts.
  return normalized.split(/[.!?]+(?=\s|$)|[\r\n]+/).some(sentenceRequestsEdit);
}

function sentenceRequestsEdit(sentence: string): boolean {
  const opening = stripPrefixes(sentence.replace(/[,;:]/g, " ").trim()).rest;
  const informational = INFORMATION_REQUEST.test(opening);
  // Transcripts often lack punctuation: "the login is broken can you fix it".
  const marked = informational ? sentence : sentence.replace(INNER_ASK, (match, word: string) => QUESTION_WORD.test(word) ? match : `${word}, `);

  let first = true, asked = false, commanding = false, afterProse = false;
  for (const clause of marked.split(/\s*[,;:]\s*|\s+(?:and then|and|then|but|so)\s+/)) {
    const stripped = stripPrefixes(clause.trim());
    asked = asked || stripped.asked;
    if (!stripped.rest) continue;
    const command = EDIT_VERB.exec(stripped.rest);
    if (command) {
      const [, verb, object] = command;
      const followsProse = afterProse && /^(?:it|this|that|them)\b/.test(object);
      if ((first && !informational) || asked || commanding || followsProse) {
        if (changesFiles(verb, object)) return true;
        afterProse = true;
      }
    }
    commanding = !informational && !afterProse && (commanding || (first && INSPECT_VERB.test(stripped.rest) && !/\bhow\b/.test(stripped.rest)));
    first = false;
    asked = false;
  }
  return false;
}

function stripPrefixes(clause: string): { rest: string; asked: boolean } {
  let rest = clause, asked = false;
  for (;;) {
    const ask = ASK_PREFIX.exec(rest);
    const prefix = ask ?? FILLER_PREFIX.exec(rest);
    if (!prefix) return { rest, asked };
    if (ask) asked = true;
    rest = rest.slice(prefix[0].length);
  }
}

function changesFiles(verb: string, object: string): boolean {
  if (/^anything\b/.test(object)) return false; // "Would you change anything?"
  if (verb === "update" && /^(?:me|us)\b/.test(object)) return false; // "Update me on the build."
  if (!AUTHORING_VERB.test(verb)) return true;

  const target = object.replace(/^(?:me|us)\s+/, "");
  const nounPhrase = target.split(NOUN_PHRASE_END)[0];
  const headNoun = nounPhrase.trim().split(/\s+/).at(-1) ?? "";
  if (!PROSE.test(headNoun)) return true;
  const destination = target.slice(nounPhrase.length).trim();
  return /^(?:in|to)\s/.test(destination) || FILE_DESTINATION.test(destination);
}
