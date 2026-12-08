import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const sandbox = path.resolve(packageDir, "../../docker/sourceweft-sandbox");
const runtime = path.join(sandbox, "html-runtime");
// The runtime scripts resolve their pinned packages the way the image does.
const env = {
  ...process.env,
  NODE_PATH: path.join(packageDir, "node_modules"),
};

const root = mkdtempSync(path.join(tmpdir(), "sourceweft-game-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function bundleGame(name: string, files: Record<string, string>) {
  const project = path.join(root, name);
  mkdirSync(project, { recursive: true });
  for (const [file, content] of Object.entries(files))
    writeFileSync(path.join(project, file), content);
  const output = path.join(project, "game.js");
  const result = spawnSync(
    process.execPath,
    [
      path.join(runtime, "game-bundle.cjs"),
      path.join(project, "main.js"),
      output,
    ],
    { env, encoding: "utf8" },
  );
  return { ...result, project, output };
}

describe("sandbox game runtime", () => {
  test("installs the same library versions in the image and the workspace", () => {
    const versions = createRequire(import.meta.url)(
      path.join(runtime, "dependencies.cjs"),
    ).versions as Record<string, string>;
    const installer = readFileSync(
      path.join(sandbox, "install-base.sh"),
      "utf8",
    );
    const manifest = JSON.parse(
      readFileSync(path.join(packageDir, "package.json"), "utf8"),
    );
    for (const name of [
      "three",
      "esbuild",
      "@dimforge/rapier3d-compat",
      "@dimforge/rapier2d-compat",
    ]) {
      expect(installer).toContain(` ${name}@${versions[name]}`);
      expect(manifest.devDependencies[name]).toBe(versions[name]);
    }
  });

  test("bundles project files and pinned libraries into one classic script", () => {
    const built = bundleGame("ok", {
      "main.js": `import { Vector3 } from "three";
import { speed } from "./config.js";
document.title = String(new Vector3(speed, 0, 0).x);`,
      "config.js": "export const speed = 7;",
    });
    expect(built.stderr).toBe("");
    expect(built.status).toBe(0);
    const document = { title: "" };
    // A classic script: no import or export is left for the page to resolve.
    new Function("document", readFileSync(built.output, "utf8"))(document);
    expect(document.title).toBe("7");
  });

  test.each([
    ["an unprovisioned package", `import a from "lodash";`, "not provisioned"],
    ["a URL", `import a from "https://example.com/a.js";`, "not provisioned"],
    ["a file outside the project", `import a from "../secret.js";`, "outside"],
    [
      "a computed import that leaves the project",
      `const n = location.hash; import("../" + n + ".js").then(console.log); const a = 1;`,
      "outside",
    ],
  ])("refuses %s", (label, source, message) => {
    writeFileSync(path.join(root, "secret.js"), "export default 'secret';");
    const built = bundleGame(label.replaceAll(" ", "-"), {
      "main.js": `${source}\nconsole.log(a);`,
    });
    expect(built.status).toBe(1);
    expect(built.stderr).toContain(message);
  });

  test("refuses a symbolic link that leaves the project", () => {
    writeFileSync(path.join(root, "target.js"), "export default 1;");
    mkdirSync(path.join(root, "linked"), { recursive: true });
    symlinkSync(
      path.join(root, "target.js"),
      path.join(root, "linked/link.js"),
    );
    const built = bundleGame("linked", {
      "main.js": `import a from "./link.js"; console.log(a);`,
    });
    expect(built.status).toBe(1);
    expect(built.stderr).toContain("outside");
  });
});
