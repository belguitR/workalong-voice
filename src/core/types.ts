export interface Speaker { id: string; displayName: string }
export interface IncomingTurn { speaker: Speaker; text: string; sessionId: string }
export interface Reply { text: string; speechText: string; changedFiles?: string[] }
export interface PlatformPort {
  sendText(channelId: string, text: string): Promise<void>;
  speak(channelId: string, text: string): Promise<void>;
}
export interface AssistantPort { answer(turn: IncomingTurn): Promise<Reply> }
export interface TranscriberPort { transcribe(pcmMono48k: Buffer): Promise<string> }
export interface SpeechPort { synthesize(text: string): Promise<Buffer> }
export interface ProjectRunner { edit(prompt: string): Promise<Reply> }
