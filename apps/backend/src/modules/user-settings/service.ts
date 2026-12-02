import type { UpdateUserSettingsRequest } from "@sourceweft/contracts";
import { bumpMemoryExtractAfter } from "../memory/extract-after";
import { userSettingsRepository } from "./repository";
import { normalizeUserSettings } from "./settings";

export class UserSettingsService {
  constructor(
    private readonly repository = userSettingsRepository,
    private readonly bumpExtractAfter = bumpMemoryExtractAfter,
  ) {}

  async getUserSettings(input: { userId: string }) {
    return {
      settings: normalizeUserSettings(
        await this.repository.findByUserId(input.userId),
      ),
    };
  }

  async updateUserSettings(input: {
    userId: string;
    patch: UpdateUserSettingsRequest;
  }) {
    // The stored value decides whether a switch went from off to on, not the
    // request: sending `true` for a switch that was already on changes nothing.
    const before = input.patch.memory
      ? normalizeUserSettings(await this.repository.findByUserId(input.userId))
          .memory
      : undefined;
    const settings = normalizeUserSettings(
      await this.repository.patchAppearance(input.userId, input.patch),
    );
    if (
      before &&
      ((!before.enabled && settings.memory.enabled) ||
        (!before.autoExtract && settings.memory.autoExtract))
    ) {
      await this.bumpExtractAfter({ userId: input.userId });
    }
    return { settings };
  }
}

export const userSettingsService = new UserSettingsService();
