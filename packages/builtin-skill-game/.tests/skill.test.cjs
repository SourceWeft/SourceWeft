const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const list = (kind) =>
  fs
    .readdirSync(path.join(root, kind), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
const templates = list("templates");
const examples = list("examples");
const games = [
  ...templates.map((name) => `templates/${name}`),
  ...examples.map((name) => `examples/${name}`),
];

test("the game skill publishes through the common HTML publisher", () => {
  const manifest = JSON.parse(read("sourceweft.capability.json"));
  assert.equal(manifest.skills[0].id, "game");
  assert.equal(manifest.skills[0].runtime.output.artifactType, "html");
  assert.equal(
    manifest.skills[0].runtime.output.publisherTool,
    "publish_artifact",
  );
  for (const tool of ["execute", "review_html_visuals", "publish_artifact"])
    assert.ok(manifest.skills[0].runtime.tools.includes(tool), tool);
  assert.match(read("SKILL.md"), /^---\nname: game\n/);
});

test("ships the three starter templates, each with a playtest", () => {
  assert.deepEqual(templates.sort(), ["arcade-2d", "physics-3d", "runner-3d"]);
  for (const name of templates)
    for (const file of ["index.html", "main.js", "interaction-checks.cjs"])
      assert.ok(
        fs.existsSync(path.join(root, "templates", name, file)),
        `${name}/${file}`,
      );
});

test("ships the four reference games, each with a playtest", () => {
  assert.deepEqual(examples.sort(), [
    "platformer-3d",
    "racing-3d",
    "shooter-2d",
    "tower-defense",
  ]);
  for (const name of examples)
    for (const file of ["index.html", "main.js", "interaction-checks.cjs"])
      assert.ok(
        fs.existsSync(path.join(root, "examples", name, file)),
        `${name}/${file}`,
      );
});

test("games declare only the capabilities they use and load nothing remotely", () => {
  const expected = {
    "templates/arcade-2d": ["storage"],
    "templates/runner-3d": ["storage"],
    "templates/physics-3d": ["runtime.compute", "storage"],
    "examples/racing-3d": ["runtime.compute", "storage"],
    "examples/platformer-3d": ["runtime.compute", "storage"],
    "examples/shooter-2d": ["storage"],
    "examples/tower-defense": ["storage"],
  };
  const sources = (name) =>
    fs
      .readdirSync(path.join(root, name))
      .filter((file) => file.endsWith(".js"))
      .map((file) => read(`${name}/${file}`))
      .join("\n");
  for (const name of games) {
    const html = read(`${name}/index.html`);
    const meta = html.match(/name="sourceweft:artifact"\s+content='([^']+)'/);
    assert.ok(meta, name);
    assert.deepEqual(JSON.parse(meta[1]).capabilities, expected[name], name);
    assert.match(html, /<script src="game\.js"><\/script>/, name);
    const code = sources(name);
    assert.doesNotMatch(html + code, /https?:\/\/(?!www\.w3\.org)/, name);
    assert.match(code, /window\.sourceweftGame/, name);
    assert.match(code, /["']blur["']/, `${name} pauses on blur`);
  }
});

test("the playtest runs on a desktop and a phone held both ways, with touch on phones", () => {
  const { VIEWPORTS } = require(path.join(root, "scripts/qa.cjs"));
  assert.deepEqual(
    VIEWPORTS.map(({ width, height, touch }) => [width, height, touch]),
    [
      [1280, 720, false],
      [390, 844, true],
      [844, 390, true],
    ],
  );
});

test("the instructions point at files that exist", () => {
  const skill = read("SKILL.md");
  for (const match of skill.matchAll(
    /`(references\/[\w.-]+|scripts\/[\w.-]+)`/g,
  ))
    assert.ok(fs.existsSync(path.join(root, match[1])), match[1]);
});
