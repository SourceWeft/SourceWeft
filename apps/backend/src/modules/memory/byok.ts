/**
 * BYOK provenance is monotonic. Once a memory has held content produced with a
 * member's own key, it stays flagged so it is never later handed to a platform
 * model. A write may raise the flag but never clear it, whichever origin or
 * scope the write carries.
 */
export function nextFromByok(existing: boolean, incoming?: boolean): boolean {
  return existing || (incoming ?? false);
}
