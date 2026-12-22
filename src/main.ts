import "dotenv/config";
import { resolve } from "node:path";
import { DiscordAdapter } from "./adapters/discord.js";
import { CodexAgent } from "./adapters/codexAgent.js";
import { PiperTts } from "./adapters/piperTts.js";
import { TurnRouter } from "./core/router.js";
import { LocalWhisperTranscriber } from "./adapters/localWhisper.js";

const required = (key: string) => { const v = process.env[key]; if (!v) throw new Error(`Missing ${key}; copy .env.example to .env and configure it.`); return v; };
const requiredPath = (key: string) => resolve(required(key));
const codex = new CodexAgent(required("PROJECT_ROOT"));
const assistant = new TurnRouter(codex, codex);
const transcriber = new LocalWhisperTranscriber(requiredPath("WHISPER_CLI"), requiredPath("WHISPER_MODEL"));
const speech = new PiperTts(requiredPath("PIPER_CLI"), requiredPath("PIPER_MODEL"));
const discord = new DiscordAdapter(required("DISCORD_BOT_TOKEN"), required("DISCORD_CLIENT_ID"), assistant, speech, transcriber);

const shutDown = () => { discord.stop(); codex.stop(); speech.stop(); transcriber.stop(); setTimeout(() => process.exit(0), 300); };
process.once("SIGINT", shutDown);
process.once("SIGTERM", shutDown);

// Speech recognition loads on /join and is freed on /leave, so an idle bot leaves the PC alone.
await speech.start();
await discord.start();
console.log("Workalong Voice is online.");
