# MSP StageQ

Show playback for macOS and Windows. It plays audio cues like QLab and runs DMX-512 lighting that follows the song's playhead, much like a Show Buddy or Lightkey timeline. It also sends SMPTE LTC locked to each song.

## What it does

- **Cue list.** Has Audio, Light and Stop cues. GO is Space, Panic is Esc, and cues can auto-continue or auto-follow.
- **Audio cues.** Each one has volume, fade-in, start/end trim, pause/resume, and seeking by clicking the waveform.
- **Lighting timeline per song.** Drop looks on the waveform, each with a fade time. Lights are worked out from the playhead, so seeking or starting mid-song always shows the right look. You can drag markers, nudge them with the arrow keys, or record live: arm ● Rec and press 1-9 while the song plays.
- **Looks (scenes).** Faders per fixture, colour pickers, quick colours and intensity for the selected fixtures, plus "Live on stage" while editing. A look only sets the channels you touched, and everything else holds.
- **Patch.** Comes with built-in profiles (Dimmer, RGB, RGBW, D+RGB, RGBWA+UV, a basic 8-channel mover) and custom channel lists. It warns you about address clashes.
- **DMX output:**
  - USB: **DMXking ultraDMX Micro / ultraDMX Pro**, Enttec DMX USB Pro, or any interface that speaks the Enttec Pro protocol
  - Network: **Art-Net** (DMXking eDMX nodes) and **sACN / E1.31**
  - A constant 40 Hz refresh, plus a 512-channel monitor
- **SMPTE LTC out.** Pick any output on your audio interface and a frame rate (24, 25, 29.97 DF or 30). Each cue has its own start timecode, and the LTC is rendered sample-locked to the song.
- **Grand master and blackout.** Both only touch intensity and colour channels, so movers don't drop.
- **Show files** (`.stageq`, JSON; older `.mspshow` files still open) with undo/redo, plus autosave if the app closes unexpectedly.

## Install

Download the latest installer from **Releases** (or from the latest *Build installers* run under Actions):

- **Mac:** `MSP-StageQ-x.y.z-mac-x64.dmg` (Intel) or `-arm64.dmg` (Apple Silicon). The app is not notarised yet, so the first launch is blocked. Open **System Settings → Privacy & Security** and click **Open Anyway**.
- **Windows:** `MSP-StageQ-Setup-x.y.z.exe`. SmartScreen may warn you because the app is unsigned. Click **More info → Run anyway**.

USB DMX on Windows needs the FTDI VCP driver, which DMXking and Enttec both link to. On macOS the interface shows up as `/dev/cu.usbserial-…`.

## Develop

```bash
npm install
npm start          # run the app
npm test           # unit tests: DMX packets, LTC encoder/decoder, lighting engine
npm run test:e2e   # end-to-end run of the real app (plays audio, checks Art-Net output)
npm run dist:mac   # build .dmg (on a Mac)
npm run dist:win   # build .exe installer (on Windows)
```

Every push to `main` builds both installers in GitHub Actions and publishes them as a GitHub Release named after the `version` in `package.json`. Bump the version to cut a new release.

## Layout

- `main.js`: Electron main process (menus, files, DMX output)
- `src/dmx-output.js`: Enttec Pro, Art-Net and sACN drivers
- `renderer/engine.js`: lighting maths (looks, timelines, fades, grand master)
- `renderer/ltc.js`: SMPTE LTC encoder
- `renderer/audio.js`: Web Audio playback and output channel routing
- `renderer/timeline.js`: waveform and lighting timeline canvas
- `renderer/app.js`: UI
