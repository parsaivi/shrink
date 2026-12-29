# Shrink

Make a video smaller than the size you need. Drop it in, pick a size, press Save.

**[Use it in your browser](https://parsaivi.github.io/shrink/)**, or get the app:

| | Download | Needs |
|---|---|---|
| Mac | [Shrink-mac.zip](https://github.com/parsaivi/shrink/releases/latest/download/Shrink-mac.zip) | macOS 15 or later, Apple silicon (M1 or newer) |
| Windows | [Shrink-windows.exe](https://github.com/parsaivi/shrink/releases/latest/download/Shrink-windows.exe) | Windows 10 or later, 64-bit |
| Ubuntu | [Shrink-ubuntu.deb](https://github.com/parsaivi/shrink/releases/latest/download/Shrink-ubuntu.deb) | Ubuntu 22.04 or later, 64-bit |

![Shrink with two videos, their ends cut, and the 20 MB button chosen](docs/shrink.png)

- Your video stays on your computer, in the browser version too. The original is never changed.
- Drag the yellow handles, or type a time like `7:37`, to cut the ends.
- Drop two or more videos to join them, in order.
- Tick "Speed it up to be less than" and set the minutes to fit a time limit. Voices keep their normal pitch.
- "Don't shrink" only cuts, joins, or turns an MKV into an MP4.

The apps are faster than the browser version and look better at very small sizes. For a long video, use an app.

## Opening it the first time

The apps are not signed with a paid Apple or Microsoft certificate, so your computer warns you once.

- **Mac:** unzip it, move Shrink to Applications and open it. When the warning appears, press Done. Then open System Settings, Privacy & Security, scroll down and press Open Anyway.
- **Windows:** when "Windows protected your PC" appears, press More info, then Run anyway.
- **Ubuntu:** in the folder with the download, run `sudo apt install ./Shrink-ubuntu.deb`.

## How it stays under the size

A 12:05 video with a 20 MB limit gets 20 MB × 8 ÷ 725 seconds, minus 4.5% to be safe: about 211,000 bits per second. Sound takes 56,000 and the picture gets the rest.

[ffmpeg](https://ffmpeg.org) with x264 then goes through the video twice. The first pass finds the hard parts, like movement. The second gives them a bigger share. If the file is still too big, it runs again a little smaller.

Before you save, Shrink encodes short samples at 1080p, 720p and 480p, compares them with the original and uses the best one. The "Will look about the same" line comes from that score (VMAF in the apps, SSIM in the browser).

In the browser, ffmpeg runs as WebAssembly. The page splits the video into 250-frame parts and encodes several at once.

## Building it

| | |
|---|---|
| Mac | `./make-app.sh` (needs Apple's command line tools and `brew install ffmpeg`; add `--release` to pack ffmpeg inside) |
| Windows, Ubuntu | `cd desktop && npm install && npm run build` |
| Browser | `npm install && npm run web`, then serve the `web` folder |
| Tests | `npm test` clicks through the page in Chrome |

`Sources/` is the Mac app in Swift. `web/` is the page, and `desktop/` wraps the same page in Electron with a normal ffmpeg. The Mac app also runs without a window: `Shrink.app/Contents/MacOS/Shrink --cli 20 first.mkv@0-457 second.mkv@10-`

## License

MIT. The downloads contain ffmpeg, which is under the GPL: see [THIRD-PARTY.md](THIRD-PARTY.md).
