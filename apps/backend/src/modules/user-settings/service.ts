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
    // The stored value decides whether a switch goes from off to on, not the
    // request: sending `true` for a switch that was already on changes nothing.
    const before = input.patch.memory
      ? normalizeUserSettings(await this.repository.findByUserId(input.userId))
          .memory
      : undefined;
    const turnsOn =
      before !== undefined &&
      ((!before.enabled && input.patch.memory?.enabled === true) ||
        (!before.autoExtract && input.patch.memory?.autoExtract === true));

    // Move the extraction floor BEFORE the switch is persisted. If the bump
    // throws the patch never runs, so memory can never end up on without the
    // floor having moved — the reverse would let extraction read what was said
    // while memory was off.
    if (turnsOn) {
      await this.bumpExtractAfter({ userId: input.userId });
    }
    const settings = normalizeUserSettings(
      await this.repository.patchAppearance(input.userId, input.patch),
    );
    return { settings };
  }
}

export const userSettingsService = new UserSettingsService();
