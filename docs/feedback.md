# Live Test Feedback and Follow-up

## Feedback observed

- Piper spoke punctuation and technical separators awkwardly, especially commas and slashes.
- Responses felt slow, although the pipeline was usable.
- When two people spoke close together, the bot could start multiple answers, overlap playback, and continue processing its own output until the session became unstable.

## Changes for the next run

- Added a per-server single-turn gate. The first accepted speaker turn owns the pipeline through playback; simultaneous or newly starting speech is logged and ignored until the turn completes.
- Added a 30-second audio capture timeout so a missing end event releases the per-server gate, and capped active/queued playback to avoid an unbounded spoken reply backlog.
- Every voice answer is now posted to the Discord text channel as soon as Codex returns, before Piper synthesis and voice playback.
- Normalized Markdown, slash/backslash separators, parentheses, brackets, braces, and common symbols into spoken words for Piper while preserving the original answer text in Discord.

## Retest checklist

1. Stop the old process and relaunch with `npm run dev` so the source changes are loaded.
2. Ask one short read-only question and confirm one transcript and one spoken answer.
3. Ask a read-only question containing a comma, slash, parentheses, and a technical path; compare the immediate Discord text with the spoken phrasing.
4. Have two authorized people begin talking at nearly the same time. Confirm only one turn is handled and the logs show the other input being ignored while busy.
5. Try one clear code edit and confirm one concise spoken summary and one Discord text summary.
6. Check that the process remains online after each case. Save relevant terminal logs if a turn fails.

## Known tradeoffs

The single-turn gate prevents overlapping work but drops speech received while busy. It is not a full multi-speaker turn queue. Text should arrive before Piper finishes synthesis, but voice playback still waits for the local process and may need further quality and latency work based on the next live sample.
