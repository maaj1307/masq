# Security

Masq handles a live camera feed, so it is built on the assumption that its own renderer
could one day be compromised, for example through a malicious lens file or a bug in a
dependency. Every layer is designed to limit the damage if that happens.

## Reporting a vulnerability

Please **do not open a public issue**. Report it privately through the repository's
**Security → Report a vulnerability** page (GitHub private vulnerability reporting). We aim to
reply within 7 days, and we credit reporters in the release notes unless you prefer otherwise.

Only the latest release receives security fixes.

## Threat model

| Asset | Threat | Mitigation |
| --- | --- | --- |
| Camera video | Exfiltration over the network | No network code; the session cancels every request that is not `masq:`, `blob:` or `data:`; CSP `connect-src` covers only the app origin |
| Your PC | Renderer compromise escalating to code execution | OS sandbox, context isolation, no Node.js in the renderer, a minimal validated IPC bridge, Electron Fuses |
| App integrity | Tampered app files or a supply-chain attack | ASAR integrity validation, SHA-256 pins on every vendored file and model, exact-version deps, install scripts disabled |
| Microphone, screen, location… | Unwanted permission use | Every permission is denied except the video camera; navigation, pop-ups and downloads are blocked |
| Lens files | Code smuggled in via content | Lenses are JSON data, checked against a strict allow-list schema; there is no `eval` or dynamic code |
| Your background picture or video | Leaking where a photo was taken | Photos are redrawn and saved as a new JPEG, which drops EXIF data such as GPS location; files never leave the PC |

## What Masq keeps on your PC

Camera frames are processed in memory and never written to disk. Masq stores only:

- your settings, favourites and last lens (in the app's local storage);
- the photo or video you chose as your own background, so it is still there next time
  (in the app's IndexedDB storage). Photos are re-encoded first and are at most 1920 px on
  the long side; videos are kept as chosen, up to 150 MB;
- snapshots, only when you take one, saved where you choose (Pictures by default).

Apart from snapshots, all of it lives in `%APPDATA%Masq`. Use **Background → Forget my
background** to delete the saved background at any time. The installer is set to keep
`%APPDATA%Masq` when you uninstall, so your settings survive a reinstall; delete that
folder to remove everything.

## Hardening in detail

### Renderer
- `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false` and `webSecurity: true`,
  with `app.enableSandbox()` applied to every process.
- The app is served from a custom privileged scheme (`masq://app`), not from `file://`. The
  protocol handler:
  - serves `GET` requests on that single host only;
  - rejects NUL bytes, backslashes and paths that escape the app folder;
  - uses a MIME allow-list;
  - never serves `package.json`;
  - adds `nosniff`, `Cross-Origin-Resource-Policy` and `no-store` headers.
- A strict **Content-Security-Policy** is sent as both an HTTP header and a meta tag:
  `default-src 'none'`, with scripts limited to `'self'` and `'wasm-unsafe-eval'` (needed for
  WebAssembly). It allows no `unsafe-inline` and no `unsafe-eval`.
- DevTools is disabled in packaged builds.

### IPC bridge
- The preload exposes one frozen object with eight small, typed functions. Raw `ipcRenderer` is never exposed.
- Every handler in the main process checks that the sender frame's URL starts with
  `masq://app` and validates every argument:
  - only fixed resolutions and frame rates are accepted;
  - frames must be the exact expected byte length;
  - snapshots must start with the PNG signature;
  - external links come from a hard-coded allow-list of keys, never from URLs.

### Session
- Permission request and permission check handlers allow only `media` with video, and only for the app origin.
- `onBeforeRequest` cancels every request outside the app's own schemes, so even a
  compromised renderer cannot reach the internet.
- `will-navigate`, `setWindowOpenHandler` and `will-download` deny everything. The spellchecker
  (a network service) is off.

### Packaged binary: Electron Fuses
`RunAsNode` off, `NODE_OPTIONS` off, `--inspect` flags off, cookie encryption on, embedded ASAR
integrity validation on, `OnlyLoadAppFromAsar` on, and extra `file://` privileges off. A
packaged Masq cannot be repurposed as a general Node.js runtime.

### Supply chain
- GitHub Actions are pinned to full commit SHAs, and Dependabot keeps them updated. Release
  builds don't use a dependency cache, and only the release job can write to the repository.
- `.npmrc` sets `ignore-scripts=true`, so no dependency runs code during install.
  `save-exact=true` pins exact versions, and `package-lock.json` is committed.
- There is one runtime dependency (`koffi`). It ships prebuilt, MIT-licensed binaries, so nothing
  is compiled on your machine. Everything else is a dev dependency that is either vendored or
  only used at build time.
- `scripts/vendor.mjs` copies third-party browser files into the app and checks each one
  against `vendor.lock.json`. Models are committed and hash-pinned too. Masq never downloads code
  or models at runtime.
- `npm run check` runs before every build. It fails if:
  - any pin doesn't match;
  - any lens fails the schema;
  - a security setting regresses (sandbox, isolation, CSP, fuses and others);
  - app code gains `eval`-like constructs or remote fetches.

### Virtual camera
The main process writes frames into the shared-memory queue created by the OBS Virtual Camera
driver. It never loads OBS code. It uses a small set of documented `kernel32` and `advapi32`
calls, which are listed in `src/main/vcam.js`, and checks every size before copying.

## Verifying it yourself

```powershell
npm run check
npx electron . --test-security
```

`--test-security` runs only in development builds. It tries, from inside the renderer, to fetch
the internet, traverse paths, run inline scripts, reach Node.js, open pop-ups and use the
microphone, then prints the result of each attempt. All of them should report `blocked`,
`unavailable` or `404`.

## Code signing

Unsigned Windows apps often trigger SmartScreen ("Windows protected your PC") until they build
up reputation. Masq has no packers, obfuscation, background services, autorun entries or
elevation, so antivirus products have nothing suspicious to flag. Even so, a release should be
signed to give users the smoothest experience. Options:

- **Azure Trusted Signing.** Low monthly cost, and gives immediate SmartScreen reputation for
  verified identities. Configure `win.azureSignOptions` in `electron-builder.yml`.
- **SignPath Foundation.** Free code signing for qualifying open-source projects.
- **OV/EV certificate.** Set `CSC_LINK` and `CSC_KEY_PASSWORD` when running `npm run dist`.

## Verifying a download

Each release includes `SHA256SUMS.txt`. Compare it with the file you downloaded:

```powershell
Get-FileHash .\Masq-Setup-1.0.0.exe -Algorithm SHA256
```

From version 1.0.1 onward, installers are built by the `Release` GitHub Actions workflow from
the tagged source, not on a personal computer. Each one carries a signed
[build provenance attestation](https://docs.github.com/actions/security-for-github-actions/using-artifact-attestations).
With the [GitHub CLI](https://cli.github.com/), you can prove the file came from this
repository's workflow:

```powershell
gh attestation verify .\Masq-Setup-1.0.1.exe --repo maaj1307/masq
```

Version 1.0.0 was built locally before this workflow existed, so it has a checksum but no
attestation.
