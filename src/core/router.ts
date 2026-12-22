import { isEditRequest } from "./editIntent.js";
import type { AssistantPort, IncomingTurn, ProjectRunner, Reply } from "./types.js";

export class TurnRouter implements AssistantPort {
  constructor(private readonly voice: AssistantPort, private readonly project: ProjectRunner) {}
  startSession(sessionId: string) { this.voice.startSession?.(sessionId); }
  endSession(sessionId: string) { this.voice.endSession?.(sessionId); }
  cancel(sessionId: string) { this.voice.cancel?.(sessionId); }
  async answer(turn: IncomingTurn): Promise<Reply> {
    // Only explicit file-change wording is routed to the local writer; other prompts stay read-only.
    if (!isEditRequest(turn.text)) return this.voice.answer(turn);
    if (await turn.approveEdit()) return this.project.edit(turn);
    const text = "That change wasn't approved, so I left the files alone.";
    return { text, speechText: text };
  }
}
