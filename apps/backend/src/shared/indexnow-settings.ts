import { parseStrictBooleanEnv } from "./env";

/**
 * IndexNow deployment settings, parsed apart from `config.ts` so the rules can
 * be tested without loading the whole configuration.
 *
 * `INDEXNOW_ENABLED` is the switch and `INDEXNOW_KEY` is the value; a key
 * alone never turns submission on. The key is not a secret: the protocol
 * publishes it in a file on the site so the receiving search engine can check
 * that the submitter controls the host.
 */
export type IndexNowSettings = {
  enabled: boolean;
  /** Empty while the feature is off and no key was given. */
  key: string;
};

/** The protocol's key format: 8 to 128 of `a-z A-Z 0-9 -`. */
const KEY_PATTERN = /^[A-Za-z0-9-]{8,128}$/;

export function resolveIndexNowSettings(
  env: NodeJS.ProcessEnv = process.env,
): IndexNowSettings {
  const enabled = parseStrictBooleanEnv("INDEXNOW_ENABLED", false, env);
  const key = env.INDEXNOW_KEY?.trim() ?? "";
  if (key && !KEY_PATTERN.test(key))
    throw new Error(
      "INDEXNOW_KEY must be 8 to 128 characters of letters, digits and hyphens.",
    );
  if (enabled && !key)
    throw new Error("INDEXNOW_ENABLED is true but INDEXNOW_KEY is not set.");
  return { enabled, key };
}
