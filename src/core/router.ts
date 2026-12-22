import { isEditRequest } from "./editIntent.js";
import type { AssistantPort, IncomingTurn, ProjectRunner, Reply } from "./types.js";

export class TurnRouter implements AssistantPort {
  constructor(private readonly voice: AssistantPort, private readonly project: ProjectRunner) {}
  async answer(turn: IncomingTurn): Promise<Reply> {
    // Only explicit file-change wording is routed to the local writer; other prompts stay read-only.
    if (isEditRequest(turn.text)) return this.project.edit(turn.text);
    return this.voice.answer(turn);
  }
}
