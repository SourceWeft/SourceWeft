---
name: game
description: Create and revise playable browser games (2D canvas arcade, three.js 3D, Rapier physics) as one offline HTML file with keyboard, touch and sound, and playtest it on desktop and phone before publishing. Use for "make me a game". Reports and pages stay with the html skill.
---

# Browser games

Produce one complete, offline `index.html` through the existing artifact workflow: the game, its libraries, assets and embedded fonts are all inside the file. Use the selected skill normally; there is no new product mode.

1. Decide the game before coding: the goal, the one verb the player repeats, how a run is lost or won, and the controls on keyboard and on a touch screen. Keep the first version small and finish it; a polished tiny game beats an unfinished large one. Read `references/game-design.md`.
2. Start from the nearest template instead of an empty file: copy `/skills/game/templates/<name>` to `/workspace/game` and rewrite it.
   - `arcade-2d`: Canvas 2D arcade, no libraries.
   - `runner-3d`: three.js, lanes, obstacles and coins.
   - `physics-3d`: three.js with Rapier physics (declares `runtime.compute`).
   - Larger reference games in `/skills/game/examples/` show finished quality for other genres: `racing-3d` (Rapier vehicle), `platformer-3d` (character controller, follow camera), `shooter-2d` (pixel-art Canvas, waves, boss), `tower-defense` (three.js grid, build panel). Read the closest one for techniques, or copy it as the starting point when it fits the request.
     The project holds `index.html` (the draft page), `main.js` (the entry) and `interaction-checks.cjs` (the playtest). The file-write tool refuses to overwrite a file that already exists: read it first and edit it, or replace it through a shell command (`cat > file <<'EOF'`). Add files and import them from `main.js`; images and audio can be imported (`import sprite from "./sprite.png"`) and are embedded. Read `references/runtime.md` for what you may import and what the page must declare.
3. Confirm `SOURCEWEFT_HTML_RUNTIME` and `SOURCEWEFT_HTML_FONTS` exist. A missing runtime, library or font is a deployment problem: report it. Never download a library, link a CDN, load a remote asset or fall back to another engine.
4. Build with `node /skills/game/scripts/build.cjs /workspace/game /workspace/index.html`. It bundles `main.js` with the provisioned libraries, then embeds fonts and assets. Imports outside the project and the provisioned libraries fail the build. Draw text with the embedded font families only, and draw symbols as shapes: a glyph the font lacks is a QA failure.
5. Write the playtest in `interaction-checks.cjs` for your game (see `references/quality.md`), then run `node /skills/game/scripts/qa.cjs /workspace/index.html /workspace/qa /workspace/game/interaction-checks.cjs`. It plays the game on a 1280×720 desktop, a 390×844 phone and an 844×390 phone, with touch on the phones, and reports errors, external requests, policy violations, glyph problems and a page that scrolls. Fix every issue, rebuild and rerun.
6. Before publishing, run `review_html_visuals` with game-specific criteria (readable HUD, nothing clipped on a phone, the start screen explains the controls, the play frame shows the game) against every image path in `qa.json` `images` (at most 24 per batch). Major visual defects, a failed playtest, an unavailable model or incomplete QA block delivery. Rebuild and recheck after any change.
7. Publish with `artifactType=html`, the final `/workspace/index.html` and the QA `expectedContentDigest`. Report only completed checks and the committed artifact/version. State plainly that the playtest shows the game runs and can be won or lost, not that it feels good; frame rate in the sandbox is software rendered and says nothing about a player's device.

# Revisions

Load the artifact with `prepare_sandbox_workspace` (artifact ID, sandbox destination) and keep `sourceArtifact.versionNo`. The published file is a bundle, not your source: if the original project is not in the workspace, say so and either rebuild the game from the published page's behaviour or make small edits to the built file, then rerun QA. Publish with `republishArtifactId` and the captured `expectedVersionNo`.

# Limits

The page runs in a sandboxed frame with an opaque origin: no network, no cookies or browser storage, no `eval`. Saving a best score uses the host's `window.sourceweft.storage` (see `references/storage.md`). Multiplayer, accounts, leaderboards shared between players, remote assets and camera, microphone or location are out of scope. The file keeps working after this skill is disabled.
