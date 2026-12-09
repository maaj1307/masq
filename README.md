# Masq

**Offline face lenses for your webcam.** Turn into a potato, a peanut, a pirate captain or a
silent-film star, live, in Zoom, Google Meet, Teams, Discord, OBS and anything else that
accepts a webcam.

Masq runs entirely on your PC. There are no accounts, no telemetry, no ads and no network
access at all: your camera never leaves the machine.

---

## Features

- **10 starter lenses.** Four characters (Spud, Nutty, Avo and Sunny) wear *your* real eyes and
  smile. Six costumes (Tycoon, Action Hero, Silver Screen, Captain, Archmage and Majesty) are 3D
  props that follow your head.
- **Real-time 3D tracking.** 478-point face mesh and blendshapes: hats bounce when you raise
  your eyebrows, beards follow your jaw as you talk, and sparkles burst when you open your
  mouth.
- **Backgrounds.** Keep your room, blur it, swap it for a studio backdrop, or put yourself in
  front of **your own photo or video**. Tracking and segmentation run on your GPU when
  available, with a CPU fallback.
- **Green screen.** Puts a flat chroma-key green behind you, so streaming apps can key you out
  and composite you over anything (in OBS: add a *Chroma Key* filter to the camera source).
- **Works everywhere.** Output goes to the OBS Virtual Camera device, so any video app can pick
  it up.
- **Keeps running in the background.** Minimise or close Masq to the tray and the lens stays
  live on your call.
- **Photo and video input.** Load an image or clip instead of the webcam to try lenses out.
  Framing adjusts automatically.
- **Snapshots, favourites, search, keyboard shortcuts** and a mirror toggle.
- **Lenses are pure data.** Each lens is a small JSON file checked against a strict schema, so
  adding one never means running new code (see [CONTRIBUTING.md](CONTRIBUTING.md)).

## Install

1. Install **[OBS Studio](https://obsproject.com/)** (free, open source). Masq uses the virtual
   camera driver that comes with it. You never need to open OBS.
2. Download `Masq-Setup-x.y.z.exe` from the [Releases page](https://github.com/maaj1307/masq/releases) and run it. The installer is
   per-user and needs no administrator rights.
3. Open Masq, choose a lens and click **Go live**.
4. In your video app, select **OBS Virtual Camera** as the camera.

> **Windows SmartScreen:** Community builds are not code-signed, so Windows may show
> "Windows protected your PC" the first time. Click **More info → Run anyway**, or build the app
> yourself from source (below). See [SECURITY.md](SECURITY.md#code-signing) for how signed
> releases work.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `←` / `→` | Previous / next lens |
| `Space` | Take a snapshot |
| `L` | Go live / stop |
| `F` | Save the current lens to favourites |
| `/` | Search lenses |
| `Esc` | Close menus and panels, or remove the lens |

To compare with your original camera, hold the compare button in the dock.

## Build from source

Requirements: Windows 10/11 x64, Node.js 20 or newer.

```powershell
npm run setup     # npm ci (install scripts disabled), fetch Electron, vendor + verify assets
npm start         # run in development
npm run check     # integrity, lens schema and security-hardening checks
npm run dist      # build the NSIS installer into dist/
```

`npm run setup` copies three.js, MediaPipe and fonts from `node_modules` into
`src/renderer/vendor` and checks every file against the SHA-256 pins in
`vendor.lock.json`. A mismatch stops the build.

Official installers are built by GitHub Actions from tagged source and come with a
checksum and a build provenance attestation. See [SECURITY.md](SECURITY.md#verifying-a-download).

> Tip: if the project lives inside a OneDrive folder, mark it "Always keep on this device" or
> move it elsewhere. Syncing `node_modules` makes installs slow.

## How it works

```
Webcam ─► MediaPipe Face Landmarker (GPU, WASM) ─► head pose + blendshapes (One-Euro smoothed)
        └► Selfie segmenter (background mask)
                         │
                         ▼
              three.js render pipeline
   composite (camera / blur / scene) ─► face paint ─► 3D props or character body ─► colour grade
                         │
         ┌───────────────┴────────────────┐
         ▼                                ▼
   preview canvas            GPU NV12 pack ─► async read-back ─► IPC
                                                           │
                                                           ▼
                               main process ─► OBS Virtual Camera shared-memory queue
```

- **Renderer (sandboxed):** tracking, rendering and UI. It has no Node.js access and talks to
  the main process only through a tiny frozen bridge (`window.masq`).
- **Main process:** owns the window, the tray and the virtual-camera writer. The writer uses
  [koffi](https://koffi.dev/) to call a handful of `kernel32` functions and fill the OBS
  shared-memory frame queue directly, so no native code is compiled during install.
- **Character lenses** cut your eyes and mouth out of the video with feathered masks and place
  them on a procedural 3D body that tilts and turns with your head.

## Project layout

```
src/main/        Electron main process: window, protocol, IPC, virtual camera
src/preload/     The minimal, frozen renderer bridge
src/renderer/    UI (index.html, styles.css, app.js)
  engine/        tracker, pose, stage (render pipeline), parts, characters, schema
  lenses/        Lens JSON files and index.json
assets/models/   MediaPipe models (bundled, hash-pinned)
scripts/         vendor, check, icon and virtual-camera self-test tools
build/           App icons
```

## Security

Masq is built to be safe to run on a work machine: it is sandboxed, makes no network
requests, uses a strict CSP, enables Electron Fuses, accepts data-only lenses and pins hashes
for every vendored file. Details and the threat model are in [SECURITY.md](SECURITY.md).

## Disclaimer

Lenses are original, generic caricature archetypes. They do not depict, and are not endorsed
by, any real person. Masq is an independent project and is not affiliated with OBS, Google
or any other camera-effects product. "OBS" is used only to name the virtual-camera driver Masq
works with.

## License

[MIT](LICENSE). Third-party components are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
