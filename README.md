# Workalong Voice

Workalong Voice is a Discord bot for talking about a software project out loud. It listens in a voice channel, answers when it is spoken to, and can change project files after the owner approves.

Speech recognition and the spoken voice run on the local PC, meaning the computer that hosts the bot. Answers come from Codex, signed in with a ChatGPT account, so no OpenAI API key is needed. Codex use counts toward that account's plan limits.

![Architecture: speech travels from Discord to the local PC, through Whisper, Conversation, Router and Codex, and returns as speech through Piper](docs/architecture.svg)

Only text requests, and any project content Codex needs, go to OpenAI. Voice recordings are never sent there.

## How a question is answered

Example: "Workalong, what does the router do?"

| Step | What it does here | What the technology is |
| --- | --- | --- |
| **1. Discord**<br>Discord servers | Carries the speaker's microphone audio to the voice channel. The bot receives each person as a separate stream. | A call service. Its voice server carries live sound, and its gateway carries events such as someone typing `/join`. |
| **2. Discord adapter**<br>Local PC, [`discord.ts`](src/adapters/discord.ts) | Checks that the speaker is allowed in the session, records until a 0.6 second pause, and unpacks the sound. It also plays replies and posts text. | An adapter connects one outside service to the program. It uses discord.js for control and @discordjs/voice for sound. Opus is the compressed format for live audio. |
| **3. Whisper**<br>Local PC, [`localWhisper.ts`](src/adapters/localWhisper.ts) | Turns the recording into text. A hint teaches it the name "Workalong". When it is unsure, it listens again without the hint, so noise is not mistaken for a request. | An open speech recognition model from OpenAI. whisper.cpp runs it locally, on an NVIDIA graphics card with the recommended setup. |
| **4. Conversation**<br>Local PC, [`conversation.ts`](src/core/conversation.ts), [`attention.ts`](src/core/attention.ts) | Decides whether the speech was meant for the bot and drops the rest. It also handles interruptions, corrections, "stop", and one answer at a time. | Plain rules written for this project. For a follow-up without the name, Codex can also judge that it was meant for someone else. |
| **5. Router**<br>Local PC, [`router.ts`](src/core/router.ts) | Separates questions, which are read-only, from file changes, which need approval. | A small set of word rules, so it takes almost no time. |
| **6. Codex**<br>Local PC and OpenAI servers, [`codexAgent.ts`](src/adapters/codexAgent.ts) | Remembers the conversation, reads project files when needed, and returns the answer piece by piece. | OpenAI's coding agent: an AI that can use tools such as reading files. One `codex app-server` process stays open in the background. |
| **7. Piper**<br>Local PC, [`piperTts.ts`](src/adapters/piperTts.ts) | Speaks each sentence as soon as it is ready. Symbols and file paths become ordinary words first. | A local text-to-speech program. It runs a small voice model with ONNX Runtime, an engine for AI models. |
| **8. Back to Discord**<br>Local PC to the call | Plays the sentences in order and posts the full answer, with exact file paths, in the text chat. | The sound is packed as Opus again and sent to everyone in the channel. |

## How a file change is approved

1. **Request.** Someone says, for example, "Workalong, fix the login bug." Unclear requests stay read-only.
2. **Wait.** The bot posts the request in the text chat with Approve and Decline buttons. It expires after 90 seconds, and questions still work meanwhile.
3. **Owner's decision.** Only the Discord account that owns the bot application can approve.
4. **Edit.** Codex can write inside the project folder for that task, for up to 10 minutes. It then returns to read-only.

## Connections and protocols

A protocol is an agreed way for two programs to exchange data.

| Connection | Protocol | What travels | What that means |
| --- | --- | --- | --- |
| Bot ↔ Discord gateway | WebSocket over TLS | Commands, button presses, channel members | An encrypted line that stays open so both sides can send at any time. |
| Bot → Discord API | HTTPS | Text replies, buttons, command registration | Encrypted web requests: one request, one response. |
| Bot ↔ Discord voice control | WebSocket over TLS | Call setup, encryption keys, who is speaking | A second open line, used only to manage the call. |
| Bot ↔ Discord voice server | RTP over UDP | Live sound as Opus packets | UDP is fast and does not resend lost packets. RTP numbers them so they play in order. |
| Protection of that sound | AES-256-GCM or XChaCha20, plus DAVE | The same packets, encrypted | The first two protect sound on the way to Discord. DAVE is Discord's end-to-end encryption, used when the call supports it. |
| Bot → Whisper | HTTP on `127.0.0.1` | WAV recording in, text out | `127.0.0.1` means "this same computer". Other devices cannot reach it. |
| Bot → Piper | Standard input and temporary WAV files | Text in, sound file out | A direct pipe between two programs. Each sound file is deleted after use. |
| Bot ↔ Codex | JSON messages over pipes (JSON-RPC style) | Requests, answer pieces, stop signals | One program asks another to do something, using structured text. |
| Codex ↔ OpenAI | Encrypted connection on port 443 | Request text, conversation history, project content it read | The only step where the answer is produced outside the local PC. |

## Setup

These steps are for Windows with an NVIDIA graphics card, which is the tested setup. Whisper uses about 0.9 GB of graphics memory during a call, and the downloaded tools need about 3 GB of disk space.

1. Install [Node.js](https://nodejs.org) 24.17 or newer, Python 3 and the Codex CLI. Run `codex login` and sign in with a ChatGPT account.
2. Clone this repository and run `npm install` in its folder.
3. Create an application with a bot in the [Discord Developer Portal](https://discord.com/developers/applications) and turn on its **Message Content** intent. Invite it with the `bot` and `applications.commands` scopes and these permissions: View Channels, Send Messages, Read Message History, Connect and Speak.
4. Set up Whisper in `.local-tools\whisper-cuda`:
   - Unpack [whisper.cpp for NVIDIA cards](https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-win-cuda-12.4.0-x64.zip) there. It creates a `Release` folder.
   - Save the [large-v3-turbo model](https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin) beside that folder.
5. Set up Piper and its voice:

   ```powershell
   python -m venv .local-tools\piper-env
   .local-tools\piper-env\Scripts\python -m pip install piper-tts
   New-Item -ItemType Directory -Force .local-tools\piper-voices
   .local-tools\piper-env\Scripts\python -m piper.download_voices --download-dir .local-tools\piper-voices en_US-lessac-medium
   ```

6. Copy `.env.example` to `.env`. Fill in the Discord token, the application ID and `PROJECT_ROOT`. The tool paths already match the steps above.
7. Run `npm run dev`.

**Without an NVIDIA card:** use a CPU build of whisper.cpp with a smaller model such as `ggml-base.en.bin`, and set `WHISPER_CLI` and `WHISPER_MODEL` to match. `whisper-server.exe` must be in the same folder as `whisper-cli.exe`.

## Usage

Join a voice channel and type `/join`, then say "Workalong" followed by a request.

| Command | What it does |
| --- | --- |
| `/join` | Starts a session for the people already in the voice channel. |
| `/leave` | Ends the session and unloads Whisper. |
| `/mute` | Turns listening off or on. |
| `/status` | Shows the state of the session. |
| `!ask <text>` | Sends a typed request from a text channel. |
| "Workalong, stop" | Interrupts the bot. |

- **Follow-ups** do not need the name for 8 seconds after an answer, or 30 seconds when only one person is in the call.
- **A new request** made before the answer starts replaces the old one.
- **The terminal** shows each command Codex runs and each file it changes, on lines starting with `[codex]`. Codex also saves every call as a chat.

## Response time

Typical times measured on a laptop with an Intel i5-11400H and an RTX 3050, for a simple question. Questions that need project files take longer.

| Stage | Time |
| --- | --- |
| Waiting for the speaker's pause | 0.6 s |
| Whisper | about 0.3 s |
| Codex, to the first sentence | about 1.6 s |
| Piper, first sentence | about 0.1 s |

The bot speaks the first sentence while Codex is still writing the rest.

## Safety

- **Session permission:** only people in the channel when `/join` was used are recorded. Their speech is transcribed locally, and speech not meant for the bot is dropped.
- **Codex sandbox:** Codex can read but not write, except during an approved change.
- **Secrets:** the Discord token is not passed to Codex, and the sandbox blocks `.env` files in the main project folder.
- **Personal add-ons:** the host's own Codex plugins, apps, hooks and MCP servers are switched off for the bot.
- **Clean shutdown:** helper programs close with the bot, even after a crash. A supervisor restarts the bot after a crash.

## Known limits

- Codex can read files outside the project. It is told not to, but nothing technically prevents it.
- Project commands that need more access, such as running tests, can fail while Codex is read-only.
- People who join after `/join` are not heard until a new session starts.
- Recognition accuracy varies with accent, microphone and background noise.
- Discord does not officially guarantee stable voice receiving for bots.

## Development

Built with TypeScript on Node.js. The core in `src/core` only knows about "something that transcribes" or "something that speaks", so each outside service in `src/adapters` can be replaced separately.

```powershell
npm test
npm run build
```

`npm test` runs the automated tests, and `npm run build` checks the types. See also [what the tests cover](docs/integration-tests.md) and the [text-to-speech comparison](docs/tts-evaluation.md).
