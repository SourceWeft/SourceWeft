import { z } from "zod";
import { billingModeSchema, billingProviderSchema } from "./billing";
import { billingDisplayCatalogSchema } from "./billing-catalog";

export const deploymentCapabilitiesSchema = z.discriminatedUnion("edition", [
  z.object({
    edition: z.literal("core"),
    billingRuntimeApiVersion: z.literal(1),
    billing: z.object({
      available: z.literal(false),
      mode: z.null(),
      checkout: z.literal(false),
      teamSubscriptions: z.literal(false),
      topup: z.literal(false),
    }),
  }),
  z.object({
    edition: z.literal("commercial"),
    billingRuntimeApiVersion: z.literal(1),
    billing: z.object({
      available: z.literal(true),
      provider: billingProviderSchema.optional(),
      paymentEnvironment: z.enum(["test", "prod"]).optional(),
      mode: billingModeSchema,
      checkout: z.boolean(),
      teamSubscriptions: z.boolean(),
      topup: z.boolean(),
      /**
       * Present when Pro can be bought with Apple In-App Purchase. Apple runs
       * beside `provider`, which stays the channel behind web checkout.
       */
      applePurchases: z
        .object({
          productIds: z.object({
            monthly: z.string().min(1),
            yearly: z.string().min(1),
          }),
        })
        .optional(),
      catalog: billingDisplayCatalogSchema,
    }),
  }),
]);

export type DeploymentCapabilities = z.infer<
  typeof deploymentCapabilitiesSchema
>;
