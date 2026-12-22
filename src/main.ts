import "dotenv/config";
import { DiscordAdapter } from "./adapters/discord.js";
import { CodexAgent } from "./adapters/codexAgent.js";
import { PiperTts } from "./adapters/piperTts.js";
import { TurnRouter } from "./core/router.js";
import { LocalWhisperTranscriber } from "./adapters/localWhisper.js";

const required = (key: string) => { const v = process.env[key]; if (!v) throw new Error(`Missing ${key}; copy .env.example to .env and configure it.`); return v; };
const codex = new CodexAgent(required("PROJECT_ROOT"));
const assistant = new TurnRouter(codex, codex);
const transcriber = new LocalWhisperTranscriber(required("WHISPER_CLI"), required("WHISPER_MODEL"));
const speech = new PiperTts(required("PIPER_CLI"), required("PIPER_MODEL"));
await new DiscordAdapter(required("DISCORD_BOT_TOKEN"), required("DISCORD_CLIENT_ID"), assistant, speech, transcriber).start();
console.log("Voice cowork Discord adapter is online.");
