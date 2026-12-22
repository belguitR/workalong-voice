# What the tests cover

Run the suite with `npm test`. The tests use small stand-ins for the outside programs, so they need no Discord token, Codex login or models.

| Area | Tests | What they check |
| --- | --- | --- |
| Being spoken to | `src/core/attention.test.ts` | Recognising the bot's name, follow-ups, and speech meant for other people. |
| Conversation | `src/core/conversation.test.ts` | One answer at a time, interruptions, replaced requests, approvals and spoken order. |
| Routing | `src/core/router.test.ts` | Questions stay read-only, and clear change requests need approval. |
| Codex | `src/adapters/codexAgent.test.ts`, `codexActions.test.ts` | Permissions, hidden secrets, time limits, streamed answers and readable action logs. |
| Approval | `src/adapters/editApproval.test.ts` | Only the bot's owner can approve, and requests expire. |
| Whisper | `src/adapters/localWhisper.test.ts` | Noise and invented words are not treated as speech. |
| Piper | `src/adapters/piperTts.test.ts` | Text is turned into natural spoken words. |

They do not cover a live Discord call, or the real Whisper, Codex and Piper programs working together. Check those by hand with `/join`.
