import { and, eq } from "drizzle-orm";
import {
  db,
  modelGatewayProfiles,
  modelGatewayProviderConfigs,
} from "@sourceweft/db";
import { requireDefaultModelGatewayProfile } from "../../../shared/model-gateway/index";
import { isReservedMemoryProfileAlias } from "../../../shared/model-gateway/memory-profile";
import { config } from "../../../shared/config";
import { ContentError } from "../../content/errors";
import {
  type ThreadModelSettings,
} from "../model-settings";

export async function resolveThreadChatProfile(input: {
  threadModelSettings: ThreadModelSettings;
  requestedProfileAlias?: string | null;
  requestedModelAlias?: string | null;
}) {
  const requestedProfileAlias =
    typeof input.requestedProfileAlias === "string"
      ? input.requestedProfileAlias.trim()
      : "";
  if (requestedProfileAlias.length > 0) {
    const profile = await findActiveChatProfileByAlias(requestedProfileAlias);
    if (profile) {
      return {
        profileAlias: profile.profileAlias,
        modelAlias: profile.modelAlias,
        persistedProfileAlias: profile.profileAlias,
        persistedModelAlias: profile.modelAlias,
      };
    }
    return resolveDefaultChatProfile();
  }
  const requestedModelAlias =
    typeof input.requestedModelAlias === "string"
      ? input.requestedModelAlias.trim()
      : "";
  if (requestedModelAlias.length > 0) {
    const profile = await resolveActiveChatProfileByModelAlias(requestedModelAlias);
    return {
      profileAlias: profile.profileAlias,
      modelAlias: profile.modelAlias,
      persistedProfileAlias: profile.profileAlias,
      persistedModelAlias: profile.modelAlias,
    };
  }

  const threadProfileAlias = input.threadModelSettings.llmProfileAlias;
  if (threadProfileAlias && !isReservedMemoryProfileAlias(threadProfileAlias)) {
    const [row] = await db
      .select({
        profileAlias: modelGatewayProfiles.profileAlias,
        modelAlias: modelGatewayProfiles.modelAlias,
      })
      .from(modelGatewayProfiles)
      .where(
        and(
          eq(modelGatewayProfiles.kind, "chat"),
          eq(modelGatewayProfiles.profileAlias, threadProfileAlias),
          eq(modelGatewayProfiles.isActive, true),
        ),
      )
      .limit(1);

    if (row) {
      return {
        profileAlias: row.profileAlias,
        modelAlias: row.modelAlias,
        persistedProfileAlias: row.profileAlias,
        persistedModelAlias: row.modelAlias,
      };
    }
  }

  return resolveDefaultChatProfile();
}

async function resolveDefaultChatProfile() {
  const defaultChatProfile = await requireDefaultModelGatewayProfile("chat");
  const fallbackProfileAlias =
    defaultChatProfile.profileAlias || config.chat.defaultModelAlias;
  const fallbackModelAlias =
    defaultChatProfile.modelAlias || config.chat.defaultModelAlias;

  return {
    profileAlias: fallbackProfileAlias,
    modelAlias: fallbackModelAlias,
    persistedProfileAlias: fallbackProfileAlias,
    persistedModelAlias: fallbackModelAlias,
  };
}

export async function resolveActiveChatProfileByModelAlias(modelAlias: string) {
  // The reserved memory-extraction alias is never user-selectable; a turn that
  // asks for it is treated as asking for a model that does not exist.
  if (isReservedMemoryProfileAlias(modelAlias)) {
    throw new ContentError(
      400,
      "MODEL_ALIAS_INVALID",
      `Model alias '${modelAlias}' is not available for chat`,
    );
  }
  const [row] = await db
    .select({
      configJson: modelGatewayProfiles.configJson,
      gatewayConfigId: modelGatewayProfiles.gatewayConfigId,
      modelAlias: modelGatewayProfiles.modelAlias,
      profileAlias: modelGatewayProfiles.profileAlias,
      kind: modelGatewayProfiles.kind,
      providerKind: modelGatewayProviderConfigs.providerKind,
    })
    .from(modelGatewayProfiles)
    .leftJoin(
      modelGatewayProviderConfigs,
      eq(modelGatewayProviderConfigs.gatewayConfigId, modelGatewayProfiles.gatewayConfigId),
    )
    .where(
      and(
        eq(modelGatewayProfiles.kind, "chat"),
        eq(modelGatewayProfiles.modelAlias, modelAlias),
        eq(modelGatewayProfiles.isActive, true),
      ),
    )
    .limit(1);

  if (!row) {
    throw new ContentError(
      400,
      "MODEL_ALIAS_INVALID",
      `Model alias '${modelAlias}' is not available for chat`,
    );
  }

  return row;
}

export async function resolveActiveChatProfileByAlias(profileAlias: string) {
  const row = await findActiveChatProfileByAlias(profileAlias);

  if (!row) {
    throw new ContentError(
      400,
      "MODEL_PROFILE_ALIAS_INVALID",
      `Model profile alias '${profileAlias}' is not available for chat`,
    );
  }

  return row;
}

async function findActiveChatProfileByAlias(profileAlias: string) {
  // Hide the reserved memory-extraction alias: callers see it as not found, so a
  // requested value falls back to the default and a required lookup rejects.
  if (isReservedMemoryProfileAlias(profileAlias)) {
    return null;
  }
  const [row] = await db
    .select({
      configJson: modelGatewayProfiles.configJson,
      gatewayConfigId: modelGatewayProfiles.gatewayConfigId,
      modelAlias: modelGatewayProfiles.modelAlias,
      profileAlias: modelGatewayProfiles.profileAlias,
      kind: modelGatewayProfiles.kind,
      providerKind: modelGatewayProviderConfigs.providerKind,
    })
    .from(modelGatewayProfiles)
    .leftJoin(
      modelGatewayProviderConfigs,
      eq(modelGatewayProviderConfigs.gatewayConfigId, modelGatewayProfiles.gatewayConfigId),
    )
    .where(
      and(
        eq(modelGatewayProfiles.kind, "chat"),
        eq(modelGatewayProfiles.profileAlias, profileAlias),
        eq(modelGatewayProfiles.isActive, true),
      ),
    )
    .limit(1);

  return row ?? null;
}
