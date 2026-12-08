# Contributing to Masq

Thanks for helping! The easiest way to contribute is a new **lens**. Lenses are plain JSON, so
you don't need to write any code.

## Getting started

```powershell
npm run setup
npm start
```

Before opening a pull request, run:

```powershell
npm run check
```

It must print `All checks passed.`

## Adding a lens

1. Create `src/renderer/lenses/<id>.json`. The `id` must match the file name: lowercase
   letters, digits and dashes, 2 to 32 characters.
2. Add the id to `src/renderer/lenses/index.json`, in the order it should appear.
3. Run `npm start` and try the lens on your webcam, or on a photo using the source menu.
   Thumbnails are generated automatically.

### Costume lens (3D props on your real face)

```json
{
  "id": "captain",
  "name": "Captain",
  "kind": "costume",
  "category": "costumes",
  "description": "Tricorn hat, eyepatch, gold hoop and a salt-weathered beard.",
  "tags": ["pirate", "hat", "beard"],
  "swatch": ["#2B1D14", "#D9AE52", "#1C1A1F"],
  "parts": [
    { "type": "hat.tricorn", "color": "#1C1A1F", "trim": "#D9AE52" },
    { "type": "beard", "style": "short", "color": "#3A2516" }
  ],
  "face": { "tint": "#FFB277", "tintStrength": 0.2 },
  "grade": { "mode": "warm", "grain": 0.15, "vignette": 0.3 }
}
```

### Character lens (your eyes and mouth on a 3D body)

```json
{
  "id": "spud",
  "name": "Spud",
  "kind": "character",
  "category": "characters",
  "description": "A proud potato wearing your eyes and your smile.",
  "swatch": ["#F6D58E", "#B98A58"],
  "character": { "body": "potato", "color": "#B98A58" },
  "scene": "butter"
}
```

## Lens reference

Unknown keys and out-of-range values are rejected. Colours are always `#RRGGBB`.

| Key | Values |
| --- | --- |
| `name` | up to 32 characters |
| `description` | up to 120 characters |
| `tags` | up to 8 strings |
| `swatch` | 2–3 colours, which drive the card art and the UI glow |
| `background` | `camera`, `blur`, `studio`, `midnight`, `dusk`, `aurora` |
| `grade.mode` | `none`, `mono`, `sepia`, `cinematic`, `warm`, `cool`; plus `grain` 0–1, `vignette` 0–1, `flicker` true/false |
| `face` | `tint`, `tintStrength` 0–1, `blush`, `blushStrength` 0–1, `stubble`, `stubbleStrength` 0–1, `eyeRings` 0–1 |
| `character.body` | `potato`, `peanut`, `avocado`, `egg` (character lenses only) |
| `scene` | `studio`, `midnight`, `dusk`, `aurora`, `butter`, `caramel`, `mint`, `sky` (character lenses only) |

### Parts (up to 12 per lens)

| `type` | Parameters |
| --- | --- |
| `hair.swoop` | `color` |
| `tie` | `color`, `shirt`, `length` 1.4–3.2 |
| `collar.ermine` | `color` |
| `glasses.aviator` | `frame`, `lens` |
| `monocle` | `frame` |
| `eyepatch` | `color` |
| `band.head` | `color` |
| `bandage` | none |
| `earring` | `color` |
| `mustache` | `color`, `curl` −1–1, `width` 0.7–1.4, `thickness` 0.6–2 |
| `beard` | `color`, `style` `short` or `long` |
| `hat.top` | `color`, `band`, `height` 0.9–1.6 |
| `hat.tricorn` | `color`, `trim` |
| `hat.wizard` | `color`, `accent` |
| `crown` | `color`, `gem`, `velvet` |
| `sparkles` | `color` |

## Content guidelines

- **No real people.** Lenses are generic archetypes, for example "Tycoon" or "Action Hero". Do
  not use real names, likenesses, logos or trademarked characters.
- Keep it fun and kind: no lenses that mock groups of people, and nothing sad, violent or
  sexual.
- All art must be original or under a compatible license.

## Code contributions

- Keep the security model intact. `npm run check` fails if the sandbox, CSP, fuses or IPC
  validation regress.
- No new runtime dependencies without discussion. Dev dependencies must be pinned exactly.
- New part types go in `src/renderer/engine/parts.js`, with their allowed parameters in
  `lens-schema.js`.
- Never add code that makes network requests.

## Releasing (maintainers)

Releases are built by GitHub Actions, never on a personal computer.

1. Bump `version` in `package.json`, for example to `1.0.1`, and commit it to `main`.
2. Tag the commit and push the tag:

   ```powershell
   git tag v1.0.1
   ```

   ```powershell
   git push origin v1.0.1
   ```

3. The **Release** workflow checks that the tag matches `package.json`, then runs every check.
   It builds the installer, writes `SHA256SUMS.txt`, attests the build's provenance, and opens a
   **draft** release.
4. Download the installer from the draft, try it, edit the release notes, then click **Publish**.

To do a test build without releasing, go to **Actions → Release → Run workflow**. The installer
is attached to the run as an artifact.
