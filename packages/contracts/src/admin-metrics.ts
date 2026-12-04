import { z } from "zod";

/**
 * Usage numbers for platform administrators (Issue #828).
 *
 * `GET /v1/admin/metrics/core` answers the headline numbers and
 * `GET /v1/admin/metrics/users` the whole users-and-conversations dashboard.
 * Both are counts only: no message, prompt or name appears in either.
 *
 * A range is the last `days` full days in the viewer's time zone, ending
 * yesterday; "previous" is the same length immediately before it.
 */

export const ADMIN_METRICS_RANGES = [7, 30, 90] as const;
export type AdminMetricsDays = (typeof ADMIN_METRICS_RANGES)[number];
export const ADMIN_METRICS_DEFAULT_DAYS: AdminMetricsDays = 30;

/** Sign-up weeks shown in the retention table, and the weeks each is followed. */
export const ADMIN_RETENTION_COHORTS = 8;
export const ADMIN_RETENTION_WEEKS = 8;

/**
 * A named zone only. PostgreSQL reads an offset such as `+08:00` with the
 * opposite sign, which would silently shift every day.
 */
function isNamedTimeZone(value: string) {
  if (!/^[A-Za-z]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const adminMetricsQuerySchema = z.object({
  days: z
    .enum(["7", "30", "90"])
    .default("30")
    .transform((value) => Number(value) as AdminMetricsDays),
  timeZone: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .default("UTC")
    .refine(isNamedTimeZone, "Unknown time zone"),
});
export type AdminMetricsQuery = z.infer<typeof adminMetricsQuerySchema>;

const count = z.number().int().nonnegative();
const ratio = z.number().min(0).max(1);
const average = z.number().nonnegative();
/** A calendar day in the viewer's time zone, `YYYY-MM-DD`. */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const compared = z.object({ current: count, previous: count });
/** `null` when there was nothing to divide by. */
const comparedRatio = z.object({
  current: ratio.nullable(),
  previous: ratio.nullable(),
});
const comparedAverage = z.object({
  current: average.nullable(),
  previous: average.nullable(),
});

const rangeSchema = z.object({
  days: z.union([z.literal(7), z.literal(30), z.literal(90)]),
  timeZone: z.string(),
  from: day,
  to: day,
});

const coreSchema = z.object({
  /** People who sent a message on the last day of the period. */
  dau: compared,
  /** …in the 7 days up to and including that day. */
  wau: compared,
  /** …in the 30 days up to and including that day. */
  mau: compared,
  /** Average daily actives over the period, divided by `mau`. */
  stickiness: comparedRatio,
  /** Sent in at least 3 of the 4 seven-day windows up to the last day. */
  longTerm: compared,
  signups: compared,
  /** Of this period's sign-ups, how many have a verified email now. */
  verifiedSignups: count,
  /** Conversations whose first message falls in the period. */
  newConversations: compared,
  /** Of those, how many have reached two turns by now. */
  multiTurnConversations: compared,
  multiTurnShare: comparedRatio,
});

export const adminMetricsCoreResponseSchema = z.object({
  range: rangeSchema,
  core: coreSchema,
});
export type AdminMetricsCoreResponse = z.infer<
  typeof adminMetricsCoreResponseSchema
>;

export const adminMetricsUsersResponseSchema = z.object({
  range: rangeSchema,
  core: coreSchema,
  daily: z.array(
    z.object({
      date: day,
      dau: count,
      /** Of the day's actives, those who signed up within the 7 days to it. */
      newUserDau: count,
      wau: count,
      mau: count,
      longTerm: count,
      newConversations: count,
      multiTurnConversations: count,
    }),
  ),
  /** Every user registered before today, counted once, at the period's end. */
  segments: z.object({
    total: count,
    longTerm: count,
    new: count,
    returning: count,
    occasional: count,
    dormant: count,
    never: count,
  }),
  /** This period's sign-ups, and what each did in their first 7 days. */
  activation: z.object({
    signups: count,
    verified: count,
    firstMessage: count,
    multiTurn: count,
    returned: count,
  }),
  retention: z.array(
    z.object({
      /** The Monday the sign-up week starts on. */
      weekStart: day,
      size: count,
      /** Users active in week 1…8 after signing up; `null` until all could be. */
      retained: z.array(count.nullable()).length(ADMIN_RETENTION_WEEKS),
    }),
  ),
  conversations: z.object({
    /** Conversations with a message in the period, however old. */
    active: compared,
    turns: compared,
    singleTurn: compared,
    multiTurn: compared,
    /** Five turns or more. */
    deep: compared,
    averageTurns: comparedAverage,
    /** Of this period's new conversations. */
    medianTurns: average.nullable(),
    /** New conversations per person who sent a message in the period. */
    perActiveUser: comparedAverage,
  }),
  /** This period's new conversations by how many turns they have by now. */
  turnDistribution: z.object({
    one: count,
    two: count,
    threeToFour: count,
    fiveToNine: count,
    tenOrMore: count,
  }),
  other: z.object({
    /** Created in the period and still present. */
    sources: compared,
    artifacts: compared,
    /** Of the runs that ended in the period as completed or failed. */
    runFailureRate: comparedRatio,
    /** Scheduled, assistant and sub-agent conversations still present. */
    automatedConversations: compared,
  }),
});
export type AdminMetricsUsersResponse = z.infer<
  typeof adminMetricsUsersResponseSchema
>;
