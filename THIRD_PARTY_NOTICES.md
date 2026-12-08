# Third-party notices

Masq is MIT-licensed. It bundles or builds on the following open-source components. Their full
license texts ship with the app (`src/renderer/vendor/**/LICENSE*`) and live in
`node_modules/<package>/LICENSE` after `npm ci`.

| Component | Version | License | Use |
| --- | --- | --- | --- |
| [Electron](https://www.electronjs.org/) (Chromium, Node.js) | 45.6.1 | MIT (Chromium: BSD-3-Clause and others) | App runtime. The packaged app also ships Electron's `LICENSES.chromium.html` |
| [three.js](https://threejs.org/) | 0.187.0 | MIT | 3D rendering |
| [MediaPipe Tasks Vision](https://ai.google.dev/edge/mediapipe) | 1.3.0 | Apache-2.0 | Face landmark tracking and segmentation (WASM) |
| MediaPipe Face Landmarker model (`face_landmarker.task`) | v1 | Apache-2.0 | Face mesh and blendshapes |
| MediaPipe Selfie Segmenter model (`selfie_segmenter.tflite`) | v1 | Apache-2.0 | Background mask |
| [koffi](https://koffi.dev/) | 3.4.1 | MIT | Calls Windows APIs for the virtual-camera writer |
| [Inter](https://rsms.me/inter/) via Fontsource | 5.3.1 | SIL Open Font License 1.1 | UI typeface |
| [Instrument Serif](https://github.com/Instrument/instrument-serif) via Fontsource | 5.3.1 | SIL Open Font License 1.1 | Display typeface |

Build-time only (not shipped): [electron-builder](https://www.electron.build/) (MIT).

## Runtime integration

Masq writes video frames into the shared-memory interface of the **OBS Virtual Camera** driver,
which the user installs separately with [OBS Studio](https://obsproject.com/) (GPL-2.0). Masq
does not include, link against or redistribute any OBS code.

## Models

The MediaPipe models are distributed by Google under the Apache License 2.0, as described in
their official model cards. They are included unmodified, and their SHA-256 hashes are pinned in
`vendor.lock.json`.
