/**
 * The framed app can make a question appear, so the answer has to be one the
 * person meant: not a click already on its way to that spot.
 */
export const ARM_MS = 800;

export function isDeliberate({
  now,
  pressedAt,
  shownAt,
}: {
  shownAt: number;
  now: number;
  /** When the pointer went down; absent for the keyboard. */
  pressedAt?: number;
}): boolean {
  const armed = shownAt + ARM_MS;
  return now >= armed && (pressedAt === undefined || pressedAt >= armed);
}

/** Runs jobs one at a time, so two never share the question on screen. */
export function createQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(job, job);
    tail = run.catch(() => undefined);
    return run;
  };
}

/** After a refusal, the same question stays away for a while. */
export function createCooldown(ms: number, now: () => number) {
  const refused = new Map<string, number>();
  return {
    refuse: (key: string) => void refused.set(key, now()),
    blocked: (key: string) => {
      const at = refused.get(key);
      return at !== undefined && now() - at < ms;
    },
  };
}
