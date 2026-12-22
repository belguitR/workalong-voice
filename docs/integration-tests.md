# Integration tests

Integration tests check whether connected parts of an application work together. For example, a test might send a request through a router and verify that the right service handles it, or launch a process adapter and inspect the arguments and environment it receives.

This project currently has automated tests for the boundaries between its core and local adapters:

- `src/core/router.test.ts` checks that user requests are routed to the read-only answer path or the edit path.
- `src/adapters/codexAgent.test.ts` checks Codex command arguments, output parsing, and environment allowlisting. It uses a fake child process, so it does not launch Codex CLI.
- `src/adapters/piperTts.test.ts` checks how text is cleaned before speech synthesis. It does not launch Piper.

Run the suite with `npm test`. These tests verify routing and adapter behavior locally; they do not exercise a live Discord session, Whisper transcription, Codex CLI, or Piper end to end.
