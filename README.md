# Voxtral Local :)

![Voxtral Local ready for speech](screenshots/main.png)

> **Speak freely. Keep every word local. :)**

Voxtral Local is a private, realtime speech transcription app for Windows,
Linux, and macOS. Node.js serves the interface to your local Chromium browser,
while WebGPU runs the q4f16 Voxtral model directly on your machine.

- **Air-gapped by design.** No cloud APIs, CDNs, analytics, or runtime downloads.
- **Realtime with WebGPU.** Stream microphone audio into a fast local model.
- **Automatic history.** Every recording is saved as a local text file.
- **One portable bundle.** Use the same release on Windows, Linux, and macOS.

The React UI, ONNX Runtime, Tekken tokenizer, and model weights are all stored
locally. Starting the app does not contact Hugging Face or any other remote
service. Everything stays on your machine. ;)

## Saved Transcript Library

![Voxtral Local showing a saved multilingual transcript](screenshots/main2.png)

Starting a recording creates a new timestamped `.txt` file under
`transcripts/`. Streaming text is saved automatically, and stopping waits for
the final write. The transcript sidebar can reopen or delete saved files. The
portable release keeps its history inside `Voxtral Local-node-portable/`, so
your transcript library survives restarts and rebuilds. :)

## Quick Start

Start the verified link-only server:

```bash
npm start
```

The equivalent commands are:

```bash
npm run start:browser
node server.mjs
```

Open `http://127.0.0.1:4173` in a Chromium-based browser. The server verifies
every model and WASM asset against `offline-manifest.json` before listening. It
binds only to loopback and exits if an asset is missing, truncated, or
corrupted.

## Portable Node Release

`release/Voxtral Local-node-portable/` is the same bundle for Windows, Linux,
and macOS. It requires Node.js 22 or newer and a Chromium-based browser with
WebGPU and `shader-f16`. It does not require `node_modules`, `npm install`, or
an internet connection.

Windows:

```bat
cd "release\Voxtral Local-node-portable"
node server.mjs
```

Linux or macOS:

```bash
cd "release/Voxtral Local-node-portable"
node server.mjs
```

Then open `http://127.0.0.1:4173`.

## Offline Guarantees

- Transformers.js has remote models disabled and uses `/models/` only.
- Model and ONNX Runtime fetches are rejected unless they target the current
  local origin.
- The server sends a Content Security Policy with `connect-src 'self'`.
- The Node server binds to `127.0.0.1` and rejects non-loopback host headers.
- Model files and WASM binaries are pinned by byte size and SHA-256 digest.
- Browser model caching is disabled; the canonical weights remain on local
  disk and are streamed into memory when initialized.

No surprise network requests. ;)

The bundled model is
`onnx-community/Voxtral-Mini-4B-Realtime-2602-ONNX` at revision
`db34633130c460bd650644fc18dc90710d9f3e38`. The q4f16 runtime bundle is 2.65
GiB and uses the model's 480 ms transcription-delay setting.

## Hardware

The browser must expose a WebGPU adapter with `shader-f16`. The app checks the
GPU, microphone API, local server, and model bundle before enabling
initialization. Audio capture is mono at 16 kHz. Voxtral supports 13 languages
and is configured for deterministic streaming transcription.

## Verify And Build

Verify the complete local bundle:

```bash
npm run verify:offline
```

Run linting, TypeScript, the production build, integrity verification, and the
Node test suite:

```bash
npm run check
```

A successful run means the application is ready for offline use. :D

Build a fresh OS-neutral portable Node folder:

```bash
npm run package:portable
```

The resulting release makes no runtime downloads. Deeper checks are available
with `npm run smoke:model` and `npm run smoke:transcription`; the latter feeds
a known 16 kHz speech fixture through the microphone and AudioWorklet path.
Rebuilding replaces application assets but preserves any existing portable
`transcripts/` directory.

## Air-Gapped Transfer

Transfer the complete `Voxtral Local-node-portable` folder. For repository
mode, transfer `models/`, `dist/`, `offline-manifest.json`, `lib/`, and
`server.mjs`; include `transcripts/` when moving existing history. If Git LFS
is used, materialize all LFS files before moving the repository into the
isolated environment. Run
`node scripts/verify-offline.mjs --dist` after a repository transfer, then
start with `node server.mjs`.

The model is distributed under Apache-2.0. Its upstream model card and the
original Transformers.js project remain the authoritative sources for model
limitations and licensing details.
