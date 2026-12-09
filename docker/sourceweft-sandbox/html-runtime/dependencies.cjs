"use strict";
const fs = require("node:fs"),
  path = require("node:path");
const versions = {
  parse5: "7.3.0",
  postcss: "8.5.26",
  "postcss-value-parser": "4.2.0",
  playwright: "1.59.1",
  // Browser game libraries and the bundler that inlines them (game-bundle.cjs).
  three: "0.187.0",
  esbuild: "0.28.2",
  "@dimforge/rapier3d-compat": "0.21.0",
  "@dimforge/rapier2d-compat": "0.21.0",
};

/** The directory of one provisioned dependency, after checking its version. */
function locate(name) {
  const root = process.env.NODE_PATH?.split(path.delimiter)[0];
  if (!root)
    throw new Error(
      "NODE_PATH must identify the provisioned HTML runtime dependencies",
    );
  if (!versions[name])
    throw new Error("Unknown HTML runtime dependency: " + name);
  const directory = path.join(root, name);
  const metadata = JSON.parse(
    fs.readFileSync(path.join(directory, "package.json"), "utf8"),
  );
  if (metadata.version !== versions[name])
    throw new Error(
      `HTML runtime requires ${name}@${versions[name]}; found ${metadata.version}`,
    );
  return directory;
}

module.exports = function load(name) {
  return require(locate(name));
};
module.exports.locate = locate;
module.exports.versions = versions;
