import type { AssistantPort, IncomingTurn, ProjectRunner, Reply } from "./types.js";

const EDIT_INTENT = /^\s*(edit|change|modify|update|fix|implement|add|remove|delete|refactor|write|create)\b|\b(?:please|can you|could you|would you|go ahead and)\s+(?:please\s+)?(?:edit|change|modify|update|fix|implement|add|remove|delete|refactor|write|create)\b/i;

export class TurnRouter implements AssistantPort {
  constructor(private readonly voice: AssistantPort, private readonly project: ProjectRunner) {}
  async answer(turn: IncomingTurn): Promise<Reply> {
    // Only explicit file-change wording is routed to the local writer; other prompts stay read-only.
    if (EDIT_INTENT.test(turn.text)) return this.project.edit(turn.text);
    return this.voice.answer(turn);
  }
}
