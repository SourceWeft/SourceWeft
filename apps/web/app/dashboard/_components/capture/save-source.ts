import { HttpClientError } from "@sourceweft/sdk";
import { trackSourceAdded } from "../../../../lib/analytics-events";
import { contentClient } from "../../../../lib/sdk";

/** What the person confirmed they want to keep as a source. */
export type SaveTarget =
  | { kind: "text"; title: string; url: string; text: string }
  | { kind: "link"; title: string; url: string };

export type SaveResult =
  | { ok: true; sourceId: string }
  | { ok: false; code: string; sourceId?: string };

function isPrivateHost(host: string) {
  if (host.startsWith("[")) {
    // Loopback, unspecified, unique-local and link-local IPv6.
    return /^\[(::1?\]|f[cd]|fe[89ab])/.test(host);
  }
  const ipv4 = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (ipv4) {
    const [first, second] = [Number(ipv4[1]), Number(ipv4[2])];
    return (
      first === 0 ||
      first === 10 ||
      first === 127 ||
      (first === 100 && second >= 64 && second <= 127) ||
      (first === 169 && second === 254) ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168)
    );
  }
  // A name without a dot is not on the public internet.
  return !host.includes(".") || /\.(local|localhost|internal)$/.test(host);
}

/**
 * Whether the server could fetch this address. It refuses the others with an
 * internal error, so they are stopped here with a reason.
 */
export function isSavableLink(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    !url.username &&
    !url.password &&
    !isPrivateHost(url.hostname.replace(/\.$/, ""))
  );
}

/**
 * `resume` is the source a failed attempt already created: indexing is retried
 * on it, because creating text sources never deduplicates.
 */
export async function saveCapturedSource(
  workspaceId: string,
  target: SaveTarget,
  resume?: { sourceId: string },
): Promise<SaveResult> {
  if (target.kind === "link" && !isSavableLink(target.url)) {
    return { ok: false, code: "UNSAVABLE_LINK" };
  }
  const title = target.title.trim().slice(0, 200) || undefined;
  let sourceId = resume?.sourceId;
  try {
    if (target.kind === "link") {
      const created = await contentClient.createUrlSource(workspaceId, {
        url: target.url,
        title,
      });
      trackSourceAdded({ kind: "url", sourceCount: 1 });
      return { ok: true, sourceId: created.source.id };
    }
    if (!sourceId) {
      const created = await contentClient.createSource(workspaceId, {
        title,
        contentText: `Source: ${target.url}\n\n${target.text}`,
      });
      sourceId = created.source.id;
    }
    await contentClient.indexSource(workspaceId, sourceId, {});
    return { ok: true, sourceId };
  } catch (error) {
    return {
      ok: false,
      code: error instanceof HttpClientError ? error.code : "UNKNOWN",
      ...(sourceId ? { sourceId } : {}),
    };
  }
}
