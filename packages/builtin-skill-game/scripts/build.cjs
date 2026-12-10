"use strict";
// Bundle a game project into the single published index.html.
//
//   node build.cjs /workspace/game /workspace/index.html
//
// The project directory holds the draft page `index.html` (it loads the game
// with `<script src="game.js"></script>` at the end of <body>) and the entry
// `main.js`. main.js may import its own files and the provisioned libraries.
const fs = require("node:fs");
const path = require("node:path");
const runtime = process.env.SOURCEWEFT_HTML_RUNTIME;
if (!runtime)
  throw new Error(
    "SOURCEWEFT_HTML_RUNTIME is required; provision the pinned runtime",
  );
const [project, output] = process.argv.slice(2);
if (!project || !output)
  throw new Error("Usage: node build.cjs project-directory index.html");
const { bundleGame } = require(path.join(runtime, "game-bundle.cjs"));
const { bundle } = require(path.join(runtime, "bundle.cjs"));

(async () => {
  const script = await bundleGame({
    entry: path.join(project, "main.js"),
    output: path.join(project, "game.js"),
  });
  const page = bundle({
    source: path.join(project, "index.html"),
    output: path.resolve(output),
    fontDirectory: process.env.SOURCEWEFT_HTML_FONTS,
    extraText: script.text,
  });
  console.log(JSON.stringify({ ...page, scriptBytes: script.bytes }, null, 2));
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
