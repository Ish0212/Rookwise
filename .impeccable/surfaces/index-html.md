---
version: 1
slug: "index-html"
primary_target: "index.html"
related_targets: ["styles.css","training.js","personal.js"]
---

Scope: every Rookwise screen (Play, Train, Opponent, the New game, promotion, resign and online dialogs). Mode: Operate. Replacement world; the old charcoal-and-blue look is the anti-reference for light mode and the source palette for dark mode.

Audience and job: casual to serious players, guests included, who sit down to play, review their own mistakes, practice them and play again.

Owner's answers: it should look like its own product, the three screens should feel like one loop, less clutter, nothing is off-limits, and it must not look like every chess site. Picked the Scoresheet card with the steer "calmer colors too bright", then asked for a dark mode that uses the third card (the usual dark chess-site palette).

Constraints: keep every element id and script-toggled class; honest-claims copy stays; guests keep full access; static files are an allowlist in two servers, so no new asset files.

## Direction contract

- **THESIS:** Rookwise is a tournament scoresheet you play on: the move record is the spine of the app, not a sidebar widget. It refuses the dark board-plus-stacked-cards chess site.
- **OWN-WORLD:** Muted baize-green ground, pale form-stock sheet, sage and off-white board, printed green rules at one weight, carbon-blue figures for anything the player or engine wrote, red pencil for mistakes and errors only. Condensed form grotesk for headings and labels, a mono for notation and numbers. Square corners, ruled boxes, no shadows, no cards. Dark mode swaps the tokens for charcoal panels, a wood-tone board and one blue accent, same structure.
- **STORY:** The visitor sees the board and a sheet already filling in, understands that every game is recorded for review, plays, then follows the sheet into Train and Opponent, which are the same ruled form.
- **FIRST VIEWPORT:** Board on the ground at left with player lines above and below and New game, Take back, Resign beneath it. A full-height sheet at right: "Your move." as the heading, four ruled form fields, then the numbered White and Black columns ruled to the bottom of the page. Primary action New game sits under the board.
- **FORM:** Tournament scoresheet and its carbon copy; position 1 of the grounded list (user's pick over the dealt direction); seed:7b04d51556e91f2a.
- **FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"

Signature move: the ruled sheet. Rules continue below the last move so the page always reads as a sheet being filled in; Train and Opponent set their forms in the same ruled boxes.

Open decisions: fonts load from Google Fonts with system fallbacks because the servers only serve an allowlist of files.
