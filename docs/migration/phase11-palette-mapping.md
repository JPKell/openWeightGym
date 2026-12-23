# Phase 11 interim: console palettes to suite themes

Status: **approved and applied** (owner, 2026-12-22): the table as proposed with Graphite → Steel, and each theme's own
highlight (not Weight Room gold). Saved choices move automatically (`weightroom/static/themes.js`, settings migration 3).

Each of the console's 17 palettes (`weightroom/static/themes.js`) moves to the nearest of the suite's 16 themes
(`@jpkell/tokens`, galaxy-standards `packages/tokens/src/themes.mjs`). Nearness was measured in OKLCH: the average
tint of each palette's grounds (light and dark background and surface) counts twice, the average of its light
and dark accent once. Accounts would move automatically at the switch and can pick any of the 16 afterwards.

| Console palette | Suite theme | Note |
|---|---|---|
| Sunflower | Hearth | Nearest warm theme; the suite has no yellow neutral, so the page loses its yellow ground. |
| Clay | Ember | Terracotta on warm linen to ember on warm neutrals. |
| Coffee | Paper | Low-chroma warm neutrals with a soft brown accent. |
| Sage | Moss | Olive neutrals and green accent. |
| Forest | Sage | Closest match of all: same hue for ground and accent. |
| Lagoon | Tide | Teal accent on cool-green neutrals. |
| Ocean | Galaxy | Galaxy and Harbour score almost the same; Galaxy keeps Ocean apart from Slate and Snow. |
| Snow | Harbour | Merged with Slate: both are blue on cool neutrals. |
| Slate | Harbour | The console's default palette. |
| Indigo | Dusk | Periwinkle accent on violet-tinted neutrals. |
| Orchid | Heather | Plum and lavender to heather. |
| Rose | Rosewood | Berry and blush to rosewood. |
| Graphite | Steel | Weak match: no suite theme has a grey accent. Steel is cool grey with violet; Slate (grey with teal) is the other choice. |
| Carbon Cyan | Slate | Grey with a cyan highlight. The suite never tints body text, so the cyan text goes. |
| Carbon Green | Moss | No grey-and-green theme exists, so this gains green-tinted neutrals. Text tint goes. |
| Carbon Amber | Graphite | Grey with amber. Text tint goes. |
| Carbon Violet | Steel | Grey with violet. Text tint goes. |

14 themes are used; Harbour, Moss and Steel take two palettes each; Sandstone and Ash take none. The console's
default palette, Slate, becomes Harbour (the suite default is Hearth).

## Questions for the owner

1. Approve the table, or change rows (Graphite is the weak one: Steel or Slate).
2. Weight Room's highlight: each theme's own, or the suite's Weight Room gold in every theme (decision 18a
   allows either; `dist/apps/weight-room.css` holds the gold). The preview shows both.
3. The four Carbon palettes tint body text; the suite never does, so that look goes.

The side-by-side preview, drawn with the suite's real token CSS, was shared with the owner as a private page
on 2026-12-22. It is not kept in the repository (design previews are retired, phase 11 step 6).
