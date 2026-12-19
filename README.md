<p align="center">
  <img src="assets/icon.png" width="120" alt="Frameline icon">
</p>

<h1 align="center">Frameline</h1>

<p align="center">
  A free, open-source video editor for <b>Windows</b>, <b>macOS</b> and <b>Linux</b>.<br>
  Cut, arrange, add titles and music, and export MP4 videos. No account, no watermark.
</p>

<p align="center">
  <a href="https://github.com/Vakajank-cy/frameline/releases/latest"><b>Download the latest version</b></a>
</p>

<p align="center"><img src="docs/screenshot.png" alt="Frameline screenshot" width="900"></p>

---

## Features

- **Multi-track timeline**: as many video and audio tracks as you like; upper video tracks are drawn on top
- **Editing**: drag clips, trim their ends, split at the playhead (S), delete or ripple delete, copy, paste and duplicate,
  snapping to the playhead and clip edges, box-select, and overwrite editing (a dropped clip replaces what is under it)
- **Media**: videos (MP4, MOV, MKV, WebM, AVI, and more), music and sound (MP3, WAV, M4A, FLAC, OGG) and pictures.
  Formats the built-in player cannot show are turned into a preview copy automatically
- **Titles**: big titles, name bars (lower thirds) and subtitles with any font, color, size, position and a background box
- **Clip properties**: scale, position, rotation, opacity, fade in and out, brightness, contrast, saturation, volume
  (up to 200%), sound fades, and speed from 0.25× to 4× (the sound keeps its pitch)
- **Looks**: one-click colour styles – Cinematic, Vintage, Black & White, Warm, Cool, Vivid and Matte – the same in the preview and the export
- **Ken Burns zoom**: a slow zoom in or out on pictures and videos
- **Subtitles**: import an `.srt` file and every line becomes a subtitle title on the timeline
- **Markers** (M) on the ruler; jump between them with Ctrl+← / Ctrl+→, and clips snap to them
- **Detach audio** from a video clip to edit the sound separately, with waveforms on audio clips
- **Live preview** with frame-accurate scrubbing, J/K/L and arrow keys, loop playback
- **Project sizes**: 16:9 (YouTube), 9:16 (TikTok, Reels, Shorts), 1:1, 4K and 720p, at 24 to 60 fps
- **Export** to MP4 (H.264 + AAC) in three quality levels, **GIF**, or **MP3** (sound only), with a progress bar.
  Export any project as vertical 9:16, square 1:1, 720p or 4K (fill or fit with black bars)
- **Save Frame as Picture** (Ctrl+Shift+E): the frame under the playhead as a full-size PNG
- **Projects** are saved as small `.frameline` files that point to your media
- Full **undo/redo** and **English and Lithuanian** (Edit → Language)

## Install

| System | File |
|---|---|
| Windows 10/11 | `Frameline-Setup-x.y.z-Windows.exe` or `Frameline-x.y.z-Windows-portable.exe` |
| macOS 12 or newer (Apple Silicon) | `Frameline-x.y.z-macOS-arm64.dmg` |
| Linux (x86_64) | `Frameline-x.y.z-Linux-x86_64.AppImage` |
| Android | `Frameline.apk` |
| iPhone / iPad | `Frameline.ipa` (install with AltStore or Sideloadly) |
| Any browser | open **https://vakajank-cy.github.io/frameline/** (or unzip `Frameline-Web.zip` onto a web server) |

On phones and in the browser, Frameline uses ffmpeg compiled to WebAssembly, so importing and exporting happen on the device itself. It works best with short videos; for long or 4K films use the computer version.

Frameline is not code-signed yet. On Windows click **More info → Run anyway**; on macOS right-click the app and choose **Open**.

## Keyboard shortcuts

| Key | Action |
|---|---|
| Space / J K L | Play and pause / back, pause, forward |
| ← → (Shift: 1 s) | One frame back or forward |
| ↑ ↓ | Previous or next edit point |
| S | Split at the playhead |
| Del / Shift+Del | Delete / ripple delete |
| T | Add a title |
| N | Snapping on or off |
| = / - / \ | Zoom the timeline in, out, or fit |
| Ctrl+E | Export (MP4, GIF, MP3) |
| Ctrl+Shift+E | Save the frame as a picture |
| M / Shift+M | Add / remove a marker |
| Ctrl+← / Ctrl+→ | Previous / next marker |

## How it works

Frameline is an Electron app. The preview plays your clips with the browser's media engine and draws every frame on
a canvas. For the export, Frameline turns the whole timeline into one FFmpeg filter graph (trims, speed changes,
scaling, fades, overlays, titles and an audio mix), so the result is rendered by [FFmpeg](https://ffmpeg.org) at full
quality.

Every build runs an automatic self-test (`npx electron . --selftest`): it creates test clips, edits a film (split, undo,
redo, pictures, sound, titles), saves and reopens the project, exports it, and checks the length, the sound and the colors
of frames in the exported MP4.

## Build it yourself

```bash
npm ci
npm start          # build and run
npm run dist       # make an installer for your system
```

## Changes

### 1.1.0
- Looks (colour styles), Ken Burns zoom, .srt subtitle import, markers
- Export to GIF and MP3, export in other sizes (vertical, square, 720p, 4K), save a frame as a picture
- The self-test checks 32 things, including real GIF, MP3 and vertical exports


## Windows installer

The Windows installer is made with [Nova Setup](https://github.com/Vakajank-cy/nova-setup). It needs no administrator rights, replaces an older Frameline installation, and adds Frameline to **Settings → Apps** with an uninstaller. If Windows SmartScreen warns you, choose **More info → Run anyway**. See the [code signing policy](CODE_SIGNING.md).

## License

[MIT](LICENSE) © 2026 Vakaris Jonas Jankauskas.
Frameline includes an FFmpeg build from [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static), which is licensed under the GPL.
