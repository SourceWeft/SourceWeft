// Builds the store package and submits it for review: `pnpm extension:publish`.
// `--dry-run` only checks the sign-in. Credentials come from `.env.submit`,
// which `wxt submit` reads itself; see the README.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The store's id for the listing, the same one production trusts.
const STORE_ID = "mbncadboebbalogplinffklifpnfglac";

export function publishSteps(version, extraArgs) {
  return [
    {
      args: ["run", "zip"],
      env: {
        VITE_WEB_BASE_URL: "https://sourceweft.com",
        VITE_API_BASE_URL: "https://api.sourceweft.com",
      },
    },
    {
      args: [
        "exec",
        "wxt",
        "submit",
        "--chrome-api-version",
        "v2",
        "--chrome-extension-id",
        STORE_ID,
        "--chrome-zip",
        `.output/sourceweftextension-${version}-chrome.zip`,
        ...extraArgs,
      ],
      env: {},
    },
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL("..", import.meta.url);
  const { version } = JSON.parse(
    readFileSync(new URL("package.json", root), "utf8"),
  );
  for (const step of publishSteps(version, process.argv.slice(2))) {
    const { status } = spawnSync("pnpm", step.args, {
      cwd: fileURLToPath(root),
      env: { ...process.env, ...step.env },
      stdio: "inherit",
    });
    if (status !== 0) process.exit(status ?? 1);
  }
}
