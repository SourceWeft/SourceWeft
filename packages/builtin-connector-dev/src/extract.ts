import {
  ConnectorItemSkipError,
  type ConnectorExtractedContent,
} from "@sourceweft/contracts";
import type { DevClient } from "./client";
import { DevError } from "./errors";
import { toConnectorItem } from "./model";
import { renderContent } from "./render";

export type ExtractDevArticleInput = {
  /** A fresh client; the account flavor's carries the key. */
  client: DevClient;
  /** `dev:article:<id>`, the id being one to ten digits without a leading 0. */
  externalId: string;
  /** Cap on the Markdown length; defaults to the package limit. */
  maxChars?: number;
  signal?: AbortSignal;
};

const EXTERNAL_ID = /^dev:article:([1-9][0-9]{0,9})$/;

/**
 * Re-reads one article and renders it as Markdown from `body_html`.
 *
 * The `contentHash` comes from the same function the scan uses over the same
 * fields (a single read carries the tags in the other shape, and the parser
 * normalises both), so an unchanged article hashes identically in both and an
 * article edited since the scan returns the new hash; nothing else is compared
 * here, the scan decides what changed. An article that is gone or unpublished
 * (404) is skipped as unreadable and the next scan reconciles it. Every other
 * failure (a bad key, a redirect, a 5xx, a hostile article url) aborts the run.
 */
export async function extractDevArticle(
  input: ExtractDevArticleInput,
): Promise<ConnectorExtractedContent> {
  const { client, signal } = input;
  const match = EXTERNAL_ID.exec(
    typeof input.externalId === "string" ? input.externalId : "",
  );
  if (match === null) throw new DevError("CONFIG_INVALID");
  signal?.throwIfAborted();

  const article = await client.getArticle(Number(match[1]));
  if (article === null) throw new ConnectorItemSkipError("unreadable");

  signal?.throwIfAborted();
  const markdown = renderContent(article, input.maxChars);
  return {
    item: toConnectorItem(article),
    contentText: markdown,
    markdown,
  };
}
