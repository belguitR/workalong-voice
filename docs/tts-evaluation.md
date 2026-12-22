# Local TTS Evaluation

This records the choice of Piper. The timings predate the current adapter, which keeps Piper loaded and speaks sentence by sentence.

## Current result

Piper remains the default. Kokoro-ONNX ran locally on Windows CPU, but the one-sample timing was slower on the test PC. Speech quality was not judged by listening, so this is not enough evidence to switch engines.

| Engine | Initialization | Sample synthesis | Audio duration | Real-time factor |
| --- | ---: | ---: | ---: | ---: |
| Kokoro-ONNX int8, `af_heart` | 0.73 s | 6.2 s | 14.9 s | 0.417 |
| Piper `en_US-lessac-medium` | per-call process | 2.2 s including process start | 16.2 s | 0.138 |

This is one punctuation-and-code sample on an Intel i5-11400H with 16 GB RAM. RTF is synthesis time divided by generated audio duration; below 1.0 means generation finished faster than playback. This benchmark measures synthesis, not Codex response time, Discord network/playback delay, or perceived voice quality.

A separate Piper raw-output timing probe on the test PC produced the first audio chunk in 1.11 seconds and finished a short two-sentence reply in 1.24 seconds. The sample was about 5.1 seconds long. Streaming would have saved roughly 0.14 seconds after the first chunk in that run; Piper process and model startup dominated. This is a single local probe, not a guaranteed latency bound.

The sample sentence contains a source path, function call, slash commands, and a timeout value. The local sample files are ignored under `.local-tools/kokoro/` and are not committed:

- `kokoro-sample.wav`
- `piper-sample.wav`

## Candidates checked

- **Kokoro 82M:** good candidate for a quality audition. The upstream model card marks the weights Apache-2.0; the `kokoro-onnx` wrapper documents an MIT license and local model files. On the test PC its measured synthesis was slower than Piper, and no listening comparison has been completed.
- **F5-TTS:** not selected for this no-cost local prototype. Its official repository says its source is MIT but its pretrained weights are CC-BY-NC. The published low-latency benchmark is on a GPU serving setup, not a CPU-only PC.
- **openWakeWord:** not selected for Windows at this point. Its project documents Linux support for its noise suppression path, and the included pretrained models are CC-BY-NC. A local transcript-prefix gate can test a phrase such as “Hey Workalong” without adding this dependency.

## Speech formatting matters

A better acoustic model does not automatically make source code pleasant to hear. Keep separate display text and speech text: render symbols into plain words, speak concise explanations instead of code blocks, and keep the exact code or path in Discord text. Test actual samples with the user before claiming that one voice is more natural.

## Kyutai Pocket TTS check

### Comparison line

`Hi team, I found the issue in src/adapters/voice.ts. Please call updateStatus(userId, channelId) before reply; then use /join or /leave. The timeout is 600 ms.`

### Feasibility and blocker

- The test PC is Windows with Python 3.11, an Intel i5-11400H (6 cores / 12 threads), 16 GB RAM, and about 2.3 GB free RAM at the time of this check.
- Kyutai's current package supports Python 3.10–3.14 and requires PyTorch 2.5+. Its docs say Windows uses CPU-only PyTorch by default. It describes Pocket TTS as CPU-oriented and streaming-capable, with an upstream first-chunk latency claim around 200 ms; that is not measured locally.
- The model download could not be performed: Kyutai's Hugging Face model is gated and returned HTTP 401 `GatedRepo` without an authenticated, accepted account. No Pocket TTS runtime or model was installed, and no synthesis, first-audio latency, RTF, or local sample was produced. Do not infer local performance from upstream hardware benchmarks.
- The model card lists CC BY 4.0 for the weights. Voice assets have their own source-specific licenses; the official voice repository lists Alba MacKenna's default English voice as CC BY 4.0, while other folders include CC0, CC BY, and some non-commercial material. Preserve attribution and choose a voice only after checking its source entry.
- Streaming is plausible in the Python package, but this project's `SpeechPort` currently returns a complete `Buffer` and Discord starts playback only after `synthesize()` finishes. Getting Pocket TTS's first chunk to Discord would require a persistent in-memory Python worker and a chunked/streaming speech interface; a per-request Python process would discard most of the warm-model and first-chunk advantage.

### Recommendation

Pocket TTS is not benchmarked or ready to switch to. The immediate blocker is gated model access; after access is available, the next check should measure first chunk and full-utterance RTF on the test PC, then compare a user-played sample. Keep Piper as the current runtime engine until that check is complete.

## Online references

- [Kokoro 82M model card](https://huggingface.co/hexgrad/Kokoro-82M)
- [Kokoro-ONNX project and license](https://github.com/thewh1teagle/kokoro-onnx)
- [Kokoro-ONNX model release files](https://github.com/thewh1teagle/kokoro-onnx/releases)
- [Kyutai Pocket TTS model card and installation notes](https://huggingface.co/kyutai/pocket-tts)
- [Kyutai voice repository and per-source license notes](https://huggingface.co/kyutai/tts-voices)
- [Kyutai Pocket TTS source repository and MIT code license](https://github.com/kyutai-labs/pocket-tts)
- [F5-TTS project and model license](https://github.com/SWivid/F5-TTS)
- [openWakeWord project, platform notes, and model license](https://github.com/dscripka/openWakeWord)
