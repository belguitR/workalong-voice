# Voice Cowork MVP (Discord first)

A local Discord voice bot with a platform-neutral core. It uses ChatGPT-account-authenticated Codex CLI for reasoning and code changes, local whisper.cpp for speech recognition, and local Piper for spoken replies. It does not use an OpenAI API key or API billing.

## Behavior

- `/join`, `/leave`, `/mute`, and `/status` control one Discord voice session. Starting a session authorizes the non-bot members present in the caller's voice channel; leaving ends that grant. `/mute` toggles voice processing for the session.
- Incoming Discord audio is decoded and attributed to Discord user IDs/names when the voice gateway supplies the mapping.
- whisper.cpp transcribes each turn locally. Read-only questions run in Codex's read-only sandbox. Clear edit requests run in Codex CLI with automatic workspace-write access to `PROJECT_ROOT`.
- Spoken and typed routing uses a conservative intent check; clear file-change instructions go to workspace-write, while questions and ambiguous requests stay read-only. Codex receives an allowlisted environment without the Discord bot token or API keys.
- Replies are posted to Discord as soon as Codex returns, then Piper speaks a separate short natural-language version. Exact paths and code stay in text instead of being read symbol-by-symbol. `!ask` replies are posted as text too.
- `!ask <text>` provides a text input path in a server text channel.
- The Discord adapter implements the platform side; the core interfaces allow a later Teams adapter without adding platform logic to the router.

## Requirements and setup

1. Install Node.js 24.17 or newer.
2. Create a Discord application and bot in the [Discord Developer Portal](https://discord.com/developers/applications). Add `bot` and `applications.commands` scopes. Grant View Channels, Send Messages, Read Message History, Connect, and Speak. Enable Message Content intent for `!ask`. Put the token and application ID in `.env`; do not share or commit the token.
3. Install Codex CLI, then sign in using the user's ChatGPT account with `codex login`. Confirm with `codex login status`. Do not set `OPENAI_API_KEY`; the CLI runner clears it when launching Codex.
4. On this workstation, whisper.cpp's Windows CPU binary and the smaller `ggml-tiny.en.bin` English model are installed in the ignored `.local-tools/whisper` directory for faster local transcription. The tiny model may transcribe less accurately than base. Set `WHISPER_CLI` and `WHISPER_MODEL` to those local files.
5. On this workstation, Piper and the `en_US-lessac-medium` voice model are installed in ignored `.local-tools` folders. Set `PIPER_CLI` and `PIPER_MODEL` to those local files.
6. Copy `.env.example` to `.env`, then set the Discord values, absolute `PROJECT_ROOT`, and local Whisper/Piper paths.
7. Run `npm install`, then `npm run dev`. Run `npm test` for the local routing and process-configuration checks, and `npm run build` for TypeScript validation.
8. Join a Discord voice channel and run `/join`. Ask a question for a spoken answer, or clearly ask for a project edit; edits run automatically within the selected project, then the bot posts and speaks a summary. Run `/leave` to stop the session.

The bot runs locally on the host PC and is offline while that PC is off. Codex CLI usage consumes the account's plan allowance; this avoids separate API billing but does not mean unlimited usage. whisper.cpp and Piper run locally and may require significant CPU and disk space.

## Current limitations

- Discord voice receive is supported by `@discordjs/voice`, but its documentation warns that audio receive stability is not guaranteed.
- The implementation has not been manually verified against a live Discord bot. A Discord application and local token configuration are still required.
- Codex CLI runs as a background process and does not create or display a ChatGPT conversation in the ChatGPT app. Voice answers and `!ask` replies are posted in Discord text; voice answers and edit summaries are also spoken.
- The bot authorizes members present when `/join` starts; members who arrive later are not authorized until the session is restarted.
- Codex runs only in the selected workspace-write sandbox for edit requests. Do not point `PROJECT_ROOT` at a directory containing unrelated or sensitive files.
- Voice is half-duplex per server: one speaker turn is handled at a time, and new speech is ignored while transcription, Codex, Piper, or playback is busy. A capture timeout releases stuck turns, and playback is capped. This prevents overlapping replies and bot self-capture, but does not provide zero-latency or simultaneous multi-speaker conversation.
- Piper input removes common Markdown, turns slash commands into spoken names, hides source paths behind a short phrase, and avoids spelling grouping punctuation aloud. Spoken summaries are still subject to the model's formatting and voice quality; the Discord text remains the exact readable result. Piper still synthesizes a full response before voice playback begins.

## No API billing

Codex must be signed in through ChatGPT OAuth. Read-only answers and code edits use the connected account's Codex allowance, while Whisper and Piper are local. Do not configure an API key.
