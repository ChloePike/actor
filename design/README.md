# Design files

This is a snapshot of the design source files, byte-identical to the live versions on claude.ai (2026-12-15). The Markdown docs in this folder (including `spec/functional-spec.md`) were translated to English in the repo and so differ from the live versions. The live versions remain the only place to edit; after changing a design online, remember to sync it back here.

| Directory | Contents | Live location |
|---|---|---|
| `spec/functional-spec.md` | Functional spec (all features, monetization, admin, tech choices) | claude.ai/artifact/L4oQMmQYU2yRmWB54xXoMg |
| `design-system/` | Design system: `tokens.json` (colors, font sizes, spacing, radii, sizes), `design-system.json`, component bundle (`components/bundle.js`, `bundle.css`), icon and badge assets, `README.md` with the rules | design system artifact `60446122-6aa3-4c97-a19b-6c235cf20e6d` |
| `main-canvas/` | Main canvas: every screen in dark / light, mobile / desktop, with all states and skeletons, 486 boards in total (`*.dc.html`); `canvas.json` is the board layout | claude.ai/code/artifact/24542ea6-5fcf-4ad0-b592-ff395e2c1104 |
| `drama-canvas/` | Drama canvas: drama channel, details, paid unlock, management, admin, etc., 78 boards | claude.ai/code/artifact/fcf66771-1057-400e-af7a-17b31c30040f |

## How to use

- To see the result: open the live locations above. `*.dc.html` depends on the canvas runtime; opening a single file directly in a browser will not render it fully.
- To compare while writing code: each board is plain HTML, so structure, copy and spacing can be read directly. The file name is the screen name; the `Light` suffix is the light version, `Mobile` is mobile, and the `Sk` prefix is the skeleton.
- Colors and sizes follow `design-system/tokens.json`; `packages/ui/src/tokens.css` in the code is generated from it.

## Boards known to be outdated

The "New episode", "Generating" and "Generation failed" boards in the drama canvas (`DramaEpisodeNew*`, `DramaEpisodeGenerating*`, `DramaEpisodeFailed*`) were drawn for "generating drama on this platform". The current approach is that an external platform, after OIDC authorization, delivers finished episodes back to us, so these three groups need to be redrawn.
