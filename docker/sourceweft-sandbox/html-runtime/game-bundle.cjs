"use strict";
// Bundle a browser game into one classic script, offline.
//
//   node game-bundle.cjs /workspace/game/main.js /workspace/game/game.js
//
// The output is referenced by the draft page with `<script src="game.js">` at
// the end of <body>; the ordinary HTML bundler then inlines it into the single
// published file. A game may import its own files and the pinned libraries
// below, nothing else, so a build can never depend on a download or on a
// package that happens to be on the machine.
const fs = require("node:fs");
const path = require("node:path");
const dependency = require("./dependencies.cjs");

const LIBRARIES = [
  "three",
  "@dimforge/rapier3d-compat",
  "@dimforge/rapier2d-compat",
];

/** How a game's own asset imports are embedded. */
const LOADERS = {
  ".png": "dataurl",
  ".jpg": "dataurl",
  ".jpeg": "dataurl",
  ".webp": "dataurl",
  ".gif": "dataurl",
  ".svg": "dataurl",
  ".mp3": "dataurl",
  ".wav": "dataurl",
  ".ogg": "dataurl",
  // Models, buffers and wasm arrive as a Uint8Array, ready for a parser.
  ".glb": "binary",
  ".bin": "binary",
  ".wasm": "binary",
  ".glsl": "text",
  ".vert": "text",
  ".frag": "text",
};

const MAX_BYTES = 25 * 1024 * 1024;

const within = (file, root) =>
  file === root || file.startsWith(root + path.sep);

function libraryOf(specifier) {
  return LIBRARIES.find(
    (name) => specifier === name || specifier.startsWith(name + "/"),
  );
}

async function bundleGame({ entry, output }) {
  entry = fs.realpathSync(entry);
  const project = path.dirname(entry);
  const nodeRoot = path.dirname(dependency.locate("three"));
  const libraryRoots = LIBRARIES.map((name) =>
    fs.realpathSync(dependency.locate(name)),
  );
  const refuse = (text) => ({ errors: [{ text }] });
  const containment = {
    name: "sourceweft-game-containment",
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        // Our own nested resolve, and imports a library makes of itself.
        if (args.pluginData?.resolving || args.kind === "entry-point") return;
        const importer = args.importer ? fs.realpathSync(args.importer) : "";
        if (libraryRoots.some((root) => within(importer, root))) return;
        const local = args.path.startsWith(".") || path.isAbsolute(args.path);
        if (!local && !libraryOf(args.path))
          return refuse(
            `"${args.path}" is not provisioned. Import project files or one of: ${LIBRARIES.join(", ")}`,
          );
        const resolved = await build.resolve(args.path, {
          resolveDir: local ? args.resolveDir : path.dirname(nodeRoot),
          kind: args.kind,
          pluginData: { resolving: true },
        });
        if (resolved.errors.length) return { errors: resolved.errors };
        const file = fs.realpathSync(resolved.path);
        const allowed = local ? [project] : libraryRoots;
        if (!allowed.some((root) => within(file, root)))
          return refuse(
            local
              ? `"${args.path}" is outside the game project directory`
              : `"${args.path}" did not resolve to the provisioned library`,
          );
        return { path: file, sideEffects: resolved.sideEffects };
      });
    },
  };
  const result = await dependency("esbuild").build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    // A classic script runs where it sits, with no module loading to satisfy.
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    charset: "utf8",
    legalComments: "eof",
    loader: LOADERS,
    nodePaths: [nodeRoot],
    plugins: [containment],
    absWorkingDir: project,
    // A project tsconfig must not redirect imports somewhere else.
    tsconfigRaw: {},
    logLevel: "silent",
    metafile: true,
  });
  // A computed import such as `import("../" + name)` is expanded by esbuild
  // without asking the plugin, so check every file that actually went in.
  for (const input of Object.keys(result.metafile.inputs)) {
    const file = fs.realpathSync(path.resolve(project, input));
    if (![project, ...libraryRoots].some((root) => within(file, root)))
      throw new Error(`"${input}" is outside the game project directory`);
  }
  const bytes = Buffer.from(result.outputFiles[0].contents);
  if (bytes.length > MAX_BYTES) throw new Error("Game script exceeds 25 MiB");
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, bytes);
  // The game's own text, so the page bundler embeds every glyph the game can
  // draw onto a canvas; the libraries' text is left out.
  const text = Object.keys(result.metafile.inputs)
    .map((input) => fs.realpathSync(path.resolve(project, input)))
    .filter(
      (file) =>
        within(file, project) &&
        /\.(?:[cm]?[jt]s|json|txt|glsl|vert|frag)$/.test(file),
    )
    .map((file) => fs.readFileSync(file, "utf8"))
    .join("\n");
  return { file: path.resolve(output), bytes: bytes.length, text };
}

module.exports = { bundleGame, LIBRARIES };

if (require.main === module) {
  const [entry, output] = process.argv.slice(2);
  if (!entry || !output) {
    console.error("Usage: node game-bundle.cjs main.js game.js");
    process.exit(1);
  }
  bundleGame({ entry, output }).then(
    ({ text, ...result }) => console.log(JSON.stringify(result, null, 2)),
    (error) => {
      console.error(error.message);
      process.exit(1);
    },
  );
}
