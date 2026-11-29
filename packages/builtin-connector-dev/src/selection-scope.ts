import { DevError } from "./errors";

/**
 * Turns a connector's selection (kind-qualified ids of users, organizations
 * and single articles) into the concrete lists a scan must read. Nothing here
 * issues a request.
 */

export type SelectionItem = { id: string; kind: string };

export type SelectionScope = {
  /** Lower-cased usernames, unique, in selection order. */
  users: string[];
  /** Lower-cased organization slugs, unique, in selection order. */
  orgs: string[];
  /** Article ids, unique, in selection order. */
  articleIds: number[];
};

const ID_PATTERN =
  /^(?:(user|org):([A-Za-z0-9_]{1,30})|(article):([1-9][0-9]{0,9}))$/;

/** Parses one selection id, requiring the declared `kind` to match the prefix
 * (the config schema enforces this; the scan never trusts less). */
export function resolveScope(items: SelectionItem[]): SelectionScope {
  const users: string[] = [];
  const orgs: string[] = [];
  const articleIds: number[] = [];
  for (const item of items) {
    const match = ID_PATTERN.exec(item.id);
    if (match === null) throw new DevError("CONFIG_INVALID");
    const kind = match[1] ?? match[3];
    if (item.kind !== kind) throw new DevError("CONFIG_INVALID");
    if (kind === "article") {
      const id = Number(match[4]);
      if (!articleIds.includes(id)) articleIds.push(id);
    } else {
      const name = (match[2] as string).toLowerCase();
      const list = kind === "user" ? users : orgs;
      if (!list.includes(name)) list.push(name);
    }
  }
  return { users, orgs, articleIds };
}
