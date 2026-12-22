# Local TTS Evaluation

## Current result

Piper remains the default. Kokoro-ONNX ran locally on Windows CPU, but the one-sample timing was slower on this workstation. Speech quality was not judged by listening, so this is not enough evidence to switch engines.

| Engine | Initialization | Sample synthesis | Audio duration | Real-time factor |
| --- | ---: | ---: | ---: | ---: |
| Kokoro-ONNX int8, `af_heart` | 0.73 s | 6.2 s | 14.9 s | 0.417 |
| Piper `en_US-lessac-medium` | per-call process | 2.2 s including process start | 16.2 s | 0.138 |

This is one punctuation-and-code sample on an Intel i5-11400H with 16 GB RAM. RTF is synthesis time divided by generated audio duration; below 1.0 means generation finished faster than playback. This benchmark measures synthesis, not Codex response time, Discord network/playback delay, or perceived voice quality.

The sample sentence contains a source path, function call, slash commands, and a timeout value. The local sample files are ignored under `.local-tools/kokoro/` and are not committed:

- `kokoro-sample.wav`
- `piper-sample.wav`

## Candidates checked

- **Kokoro 82M:** good candidate for a quality audition. The upstream model card marks the weights Apache-2.0; the `kokoro-onnx` wrapper documents an MIT license and local model files. On this workstation its measured synthesis was slower than Piper, and no listening comparison has been completed.
- **F5-TTS:** not selected for this no-cost local prototype. Its official repository says its source is MIT but its pretrained weights are CC-BY-NC. The published low-latency benchmark is on a GPU serving setup, not this CPU-only workstation.
- **openWakeWord:** not selected for Windows at this point. Its project documents Linux support for its noise suppression path, and the included pretrained models are CC-BY-NC. A local transcript-prefix gate can test a phrase such as “Hey Workalong” without adding this dependency.

## Speech formatting matters

A better acoustic model does not automatically make source code pleasant to hear. Keep separate display text and speech text: render symbols into plain words, speak concise explanations instead of code blocks, and keep the exact code or path in Discord text. Test actual samples with the user before claiming that one voice is more natural.

## Online references

- [Kokoro 82M model card](https://huggingface.co/hexgrad/Kokoro-82M)
- [Kokoro-ONNX project and license](https://github.com/thewh1teagle/kokoro-onnx)
- [Kokoro-ONNX model release files](https://github.com/thewh1teagle/kokoro-onnx/releases)
- [F5-TTS project and model license](https://github.com/SWivid/F5-TTS)
- [openWakeWord project, platform notes, and model license](https://github.com/dscripka/openWakeWord)
