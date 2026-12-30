import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DRAIN_RETURN_MS, DRAIN_SETTLE_MS } from "../worker/shutdown";

const repositoryFile = (relative: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../../${relative}`, import.meta.url)),
    "utf8",
  );

function workerServiceBlock(compose: string): string {
  const lines = compose.split("\n");
  const startIndex = lines.findIndex((line) => line === "  worker:");
  if (startIndex === -1) {
    throw new Error("worker service block not found in docker-compose.yml");
  }
  const endIndex = lines.findIndex(
    (line, index) => index > startIndex && /^ {2}[a-zA-Z0-9_-]+:$/.test(line),
  );
  return lines
    .slice(startIndex, endIndex === -1 ? undefined : endIndex)
    .join("\n");
}

function commentBlockAbove(content: string, targetLine: string): string {
  const lines = content.split("\n");
  const index = lines.indexOf(targetLine);
  if (index === -1) {
    throw new Error(`line not found: ${targetLine}`);
  }
  let start = index;
  while (start > 0) {
    const previousLine = lines[start - 1];
    if (previousLine === undefined || !previousLine.startsWith("#")) {
      break;
    }
    start -= 1;
  }
  return lines.slice(start, index).join("\n");
}

describe("worker shutdown drain in the shipped deployment files", () => {
  it("Compose sets 45 seconds for the worker only", () => {
    const compose = repositoryFile("docker/docker-compose.yml");
    const workerBlock = workerServiceBlock(compose);

    expect(workerBlock).toContain(
      "WORKER_SHUTDOWN_DRAIN_SECONDS: ${WORKER_SHUTDOWN_DRAIN_SECONDS:-45}",
    );
    const occurrences =
      compose.split("WORKER_SHUTDOWN_DRAIN_SECONDS").length - 1;
    expect(occurrences).toBe(2);
  });

  it("the worker's stop grace period leaves room for the drain to end", () => {
    const compose = repositoryFile("docker/docker-compose.yml");
    const workerBlock = workerServiceBlock(compose);

    expect(workerBlock).toContain("stop_grace_period: 1m");
    expect(45 + (DRAIN_SETTLE_MS + DRAIN_RETURN_MS) / 1000).toBeLessThan(60);
  });

  it("both example files document the variable with their defaults", () => {
    const dockerExample = repositoryFile("docker/.env.example");
    const backendExample = repositoryFile("apps/backend/.env.example");

    expect(dockerExample).toContain("WORKER_SHUTDOWN_DRAIN_SECONDS=45");
    expect(
      commentBlockAbove(dockerExample, "WORKER_SHUTDOWN_DRAIN_SECONDS=45"),
    ).toContain("stop grace");

    expect(backendExample).toContain("WORKER_SHUTDOWN_DRAIN_SECONDS=5");
    expect(
      commentBlockAbove(backendExample, "WORKER_SHUTDOWN_DRAIN_SECONDS=5"),
    ).toContain("stop grace");
  });
});
