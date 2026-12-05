import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

// What the Chrome Web Store reads from the package itself.
const read = (path) =>
  JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));

test("the build carries a version the store accepts", () => {
  const { version } = read("package.json");
  assert.match(version, /^\d+(\.\d+){0,3}$/);
  assert.ok(
    version.split(".").some((part) => Number(part) > 0),
    "the store refuses an all-zero version",
  );
});

test("every language's description fits the store's 132 characters", () => {
  const locales = readdirSync(new URL("../public/_locales", import.meta.url));
  assert.ok(locales.length > 0);
  for (const locale of locales) {
    const { message } = read(
      `public/_locales/${locale}/messages.json`,
    ).extensionDescription;
    assert.ok(message.length > 0 && message.length <= 132, locale);
  }
});
