# Live Test Feedback and Follow-up

## Feedback observed

- Piper spoke punctuation and technical separators awkwardly, especially commas and slashes.
- Responses felt slow, although the pipeline was usable.
- When two people spoke close together, the bot could start multiple answers, overlap playback, and continue processing its own output until the session became unstable.

## Changes for the next run

- Added a per-server single-turn gate. The first accepted speaker turn owns the pipeline through playback; simultaneous or newly starting speech is logged and ignored until the turn completes.
- Normalized common Markdown, separators, and symbols before Piper synthesis while keeping the original answer text available for Discord text replies.
- Documented that read-only voice answers are currently spoken only; `!ask` replies and code-edit summaries are posted to Discord text.

## Retest checklist

1. Stop the old process and relaunch with `npm run dev` so the source changes are loaded.
2. Ask one short read-only question and confirm one transcript and one spoken answer.
3. Ask a read-only question containing a comma, a slash, and a technical path; judge the spoken phrasing and compare any text reply available in Discord.
4. Have two authorized people begin talking at nearly the same time. Confirm only one turn is handled and the logs show the other input being ignored while busy.
5. Try one clear code edit and confirm one concise spoken summary and one Discord text summary.
6. Check that the process remains online after each case. Save relevant terminal logs if a turn fails.

## Known tradeoffs

The single-turn gate prevents overlapping work but drops speech received while busy. It is not a full multi-speaker turn queue. Codex and local Piper still add latency, and Piper's pronunciation of technical text may need further adjustment based on the next live sample.
