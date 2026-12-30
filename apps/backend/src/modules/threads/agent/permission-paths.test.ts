import assert from "node:assert/strict";
import type { BackendProtocolV2 } from "deepagents";
import { test } from "vitest";
import { PrefixedBackendAdapter } from "./composite-backend-adapter";
import {
  fromPermissionPath,
  isDrivePath,
  permissionRulePaths,
  toPermissionPath,
  withUpperCaseDrive,
} from "./permission-paths";

test("a drive path gets a leading slash inside the permission layer, and loses it again", () => {
  assert.equal(toPermissionPath("C:/Users/me/a.txt"), "/C:/Users/me/a.txt");
  assert.equal(toPermissionPath("c:/Users/me"), "/C:/Users/me");
  assert.equal(fromPermissionPath("/C:/Users/me/a.txt"), "C:/Users/me/a.txt");
  assert.equal(fromPermissionPath("/c:/Users/me"), "C:/Users/me");
  assert.equal(fromPermissionPath("/C:"), "C:/");
  assert.equal(fromPermissionPath("/C:/"), "C:/");
  assert.equal(withUpperCaseDrive("d:/work"), "D:/work");
});

test("paths that are not drive paths are left alone", () => {
  for (const path of [
    "/",
    "/kb",
    "/Users/me/a.txt",
    "/CC:/x",
    "/C:x",
    "relative/C:/x",
  ]) {
    assert.equal(fromPermissionPath(path), path);
  }
  for (const path of ["/", "/Users/me", "C:foo", "C:\\Users\\me", "//host/x"]) {
    assert.equal(toPermissionPath(path), path);
    assert.equal(withUpperCaseDrive(path), path);
    assert.equal(isDrivePath(path), false);
  }
});

test("rule paths cover a directory and what is beneath it", () => {
  assert.deepEqual(permissionRulePaths("/"), ["/**"]);
  assert.deepEqual(permissionRulePaths("/kb"), ["/kb", "/kb/**"]);
  assert.deepEqual(permissionRulePaths("/workspace/"), [
    "/workspace",
    "/workspace/**",
  ]);
  assert.deepEqual(permissionRulePaths("C:/Users/me/files"), [
    "/C:/Users/me/files",
    "/C:/Users/me/files/**",
  ]);
  assert.deepEqual(permissionRulePaths("D:/"), ["/D:", "/D:/**"]);
  // A name's pattern characters are escaped, so they match themselves.
  assert.deepEqual(permissionRulePaths("/Users/me/Work (new)/files [1]"), [
    "/Users/me/Work \\(new\\)/files \\[1\\]",
    "/Users/me/Work \\(new\\)/files \\[1\\]/**",
  ]);
});

test("a route adapter for a drive directory asks the backend for drive paths", async () => {
  const root = "C:/Users/Me/files";
  const asked: string[] = [];
  const inner = {
    async ls(path: string) {
      asked.push(path);
      return {
        files: [
          { path: `${root}/a.txt`, is_dir: false },
          // NTFS may report another case than the one the root was given in.
          { path: "c:/users/me/files/Sub", is_dir: true },
        ],
      };
    },
    async read(path: string) {
      asked.push(path);
      return { content: "x" };
    },
  } as unknown as BackendProtocolV2;
  const adapter = new PrefixedBackendAdapter(root, inner);

  const listing = await adapter.ls("/");
  await adapter.read("/sub/b.txt");

  assert.deepEqual(asked, [root, `${root}/sub/b.txt`]);

  // A whole drive as the working directory.
  const drive = new PrefixedBackendAdapter("D:/", inner);
  asked.length = 0;
  await drive.ls("/");
  await drive.read("/b.txt");
  assert.deepEqual(asked, ["D:/", "D:/b.txt"]);
  assert.deepEqual(
    listing.files?.map((file) => file.path),
    ["/a.txt", "/Sub/"],
  );
});
