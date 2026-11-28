# Audio probe primitives

`probe.mjs` generates 16 kHz PCM16 tone frames, decodes format-2 media frames and records WAV and level/sequence statistics. `live.mjs` supplies an injectable call-request and browser-leg authentication workflow. Its transport and clock are injected; the tests do not open a network connection.

An injectable localhost HTTP/WebSocket transport initiates the call and streams a tone every 20 ms; a caller must supply a Node-compatible WebSocket implementation. This is not a runnable G0 probe: a live CLI, inbound answering, prerecorded WAV playback, live latency measurement and G0 evidence generation are unavailable. The offline command below does not use this workflow. The documented internal probe response shape is not specified; the helper assumes the normal `browserLeg` response shape and requires integration verification. Capture timestamps alone do not establish synchronized clocks.

Run `node --test tools/audio-probe/*.test.mjs` from the repository root.

## Offline WAV comparison / 离线 WAV 对比

From the repository root with Python 3.10+ (standard library only), explicitly pass two existing **local** files:

```sh
python -B tools/audio-probe/audio_probe.py analyze-wav --reference reference.wav --capture capture.wav --max-lag-ms 250
```

Use regular files on a local volume, not URLs, UNC paths, network mounts, links, devices or stdin. The caller must ensure the volume really is local: a regular file path cannot portably establish the backing mount. Both inputs must be little-endian RIFF/WAVE with one uncompressed mono signed PCM16 data chunk (format tag 1; no WAVE_FORMAT_EXTENSIBLE), at the same rate (8, 16 or 48 kHz). Each file is limited to 10 seconds of PCM, 64 KiB of container overhead, and 1,025,536 bytes total. Inputs are read only; the command does not discover files, record, play audio, contact a service, or write audio or report files.

Stdout is one versioned JSON object, without paths, metadata text, or raw samples. `reference` and `capture` contain whole-file sample count, duration, peak and RMS in PCM units, mean-removed RMS (`ac_rms`), `near_silence` (AC RMS ≤ 32 PCM units), and count/fraction of samples at either PCM rail (`-32768`, `32767`; clipping indicator only). Exit 0 means the files were analyzed, including when `alignment.status` is `undetermined`; read that field, not the exit code, for the estimate. File/analysis validation errors yield JSON `error` and exit 2; command syntax errors use argparse's stderr and exit 2.

The search examines integer lags in both directions (`--max-lag-ms`: 1–500, default 250). Each candidate must overlap at least 80 ms and half of the shorter file. It screens up to 257 evenly spaced pairs per lag using mean-removed Pearson correlation and checks the selected lag, nearest neighbors and strongest screened competitor on full overlaps. `estimated` reports a signed correlation and signed sample/ms offset: positive means the capture trails the reference; negative means it leads. The absolute screening score must reach 0.75 and outrank a competing peak by at least 0.08; the full overlap must meet the correlation floor and the selected peak must remain stronger. It must also contain at least 20 ms worth of paired samples whose amplitudes each differ from their respective overlap medians by more than 32 PCM units. Short, quiet, low-correlation, ambiguous or boundary-limited comparisons stay `undetermined` with a reason and null lag when the corresponding check fails. Use an aperiodic reference; a periodic tone may match at multiple offsets.

在仓库根目录用 Python 3.10+ 按上面的命令显式提供参考和采集 WAV。仅接受本地普通文件、同采样率（8/16/48 kHz）的单声道小端 PCM16，每份最长 10 秒、容器开销最多 64 KiB。它不连 Core 或 localhost、不录放、不写文件；标准输出只有一行版本化 JSON，不含路径或原始样本。`estimated` 仅代表两份文件的相对样本偏移，正值表示采集滞后；`undetermined` 时偏移为 `null`，进程仍可正常退出。削波计数是数字满刻度触顶迹象，不代表模拟链路没有／必有削波。

Residual limits / 剩余限制: sampled screening can miss sparse signals or alternative peaks. File start offsets, drift, dropouts, noise and processing can change the result. No synchronized clock, transport loss, media direction, cellular behavior or G0 acceptance is established by any result from this mode. No resampling or live probe behavior is provided by this command. 这不是单向、双向或蜂窝验收证据，也不证明端到端时延。

When authorized for future execution, run the independent synthetic-only regressions from the repository root (temporary WAV fixtures contain generated samples only):

```sh
python -B -m unittest discover -s tools/audio-probe -p test_audio_probe.py
```
