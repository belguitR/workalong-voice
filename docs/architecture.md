# Voice Cowork Architecture

## Purpose

This is a local, Discord-first voice cowork prototype. It uses local speech recognition and synthesis, plus Codex CLI authenticated with a ChatGPT account. It does not use the OpenAI API or create a visible ChatGPT conversation. A future platform adapter can implement the same core ports without moving Discord-specific behavior into the core.

## Components

| Component | Responsibility |
| --- | --- |
| Discord adapter (`src/adapters/discord.ts`) | Slash commands, session membership, speaker IDs, voice receive, text input, reply routing, and playback. |
| Session and turn router (`src/core/`) | Session-scoped authorized speakers and read-only versus project-edit routing. |
| Local Whisper adapter (`src/adapters/localWhisper.ts`) | Converts received PCM audio into local text using whisper.cpp. |
| Codex adapter (`src/adapters/codexAgent.ts`) | Runs Codex CLI in read-only mode for questions and workspace-write mode for explicit edit requests. |
| Piper adapter (`src/adapters/piperTts.ts`) | Converts a concise spoken reply into Discord-compatible PCM, removes common markup, and avoids reading source paths and grouping punctuation literally. |
| Local supervisor (`scripts/voice-supervisor.mjs`) | Restarts the application process after an unexpected exit, with bounded backoff. |

## Voice turn sequence

```plantuml
@startuml
actor Speaker
participant "Discord voice gateway" as Discord
participant "Discord adapter" as Adapter
participant "Session gate" as Session
participant "whisper.cpp" as Whisper
participant "Turn router" as Router
participant "Codex CLI" as Codex
participant "Piper TTS" as Piper
participant "Discord text channel" as Text

Speaker -> Discord: speaks
Discord -> Adapter: speaker ID + Opus packets
Adapter -> Session: authorized and not muted?
Session --> Adapter: allow one active turn per server
Adapter -> Adapter: decode Opus, downmix and prepare PCM
Adapter -> Whisper: transcribe local audio
Whisper --> Adapter: transcript
Adapter -> Router: speaker + transcript
alt read-only question
  Router -> Codex: answer with read-only sandbox
else explicit code edit
  Router -> Codex: edit within PROJECT_ROOT workspace
end
Codex --> Adapter: exact text + separate spoken summary
Adapter -> Text: post exact response immediately
Adapter -> Piper: normalize the separate spoken summary and synthesize locally
Piper --> Adapter: PCM audio
Adapter -> Discord: play one queued reply
Adapter -> Session: release active-turn gate
@enduml
```

## Session and concurrency behavior

`/join` authorizes non-bot members already present in the caller's voice channel. `/leave` revokes the session. The adapter now holds one per-server turn gate from the beginning of a speaker capture through playback. While occupied, new overlapping speech is ignored. This is intentionally half-duplex: it avoids concurrent Codex calls, overlapping TTS replies, and processing people while the bot is speaking. A later design could queue speaker audio, but it needs bounded queueing and explicit turn boundaries.

## Latency notes

The local tiny English Whisper model is selected for speed and may be less accurate than larger models. A turn is sequential: Discord audio capture, local transcription, Codex response, local Piper synthesis, then playback. Codex returns separate exact Discord text and a short spoken summary, so paths and code are not read literally. Piper still returns a complete audio buffer before playback starts; its process startup/model loading and Codex response time remain noticeable. The prototype cannot promise zero lag.

## Local setup

See the root [README](../README.md) for Discord app scopes and permissions, local tool paths, `.env` fields, launch commands, and known limitations. Never commit `.env`, Discord tokens, model files, or local tool binaries.
