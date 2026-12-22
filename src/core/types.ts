export interface Speaker { id: string; displayName: string }
export interface IncomingTurn {
  speaker: Speaker;
  text: string;
  sessionId: string;
  approveEdit: () => Promise<boolean>;
  // False when the bot's name was not said, so the words may be meant for someone else.
  named?: boolean;
  // What the same person said just before, still unanswered.
  earlier?: string;
  // Receives each spoken sentence as soon as it is ready.
  onSpeech?: (sentence: string) => void;
}
// ignored: the assistant judged that the words were not meant for it.
export interface Reply { text: string; speechText: string; ignored?: boolean }
export interface AssistantPort {
  answer(turn: IncomingTurn): Promise<Reply>;
  startSession?(sessionId: string): void;
  endSession?(sessionId: string): void;
  // Stops the running work but keeps the conversation.
  cancel?(sessionId: string): void;
}
export interface TranscriberPort {
  transcribe(pcmMono48k: Buffer): Promise<string>;
  // Loads and frees the speech model, which can take a lot of memory.
  start?(): Promise<void>;
  stop?(): void;
}
export interface SpeechPort { synthesize(text: string): Promise<Buffer> }
export interface ProjectRunner { edit(turn: IncomingTurn): Promise<Reply> }
