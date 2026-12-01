import { database } from "@sourceweft/db";
import {
  updateUserSettingsRequestSchema,
  type UpdateUserSettingsRequest,
} from "@sourceweft/contracts";

export class UserSettingsRepository {
  async userExists(userId: string) {
    const result = await database.query('select id from "user" where id = $1', [
      userId,
    ]);
    return result.rowCount === 1;
  }

  async findByUserId(userId: string): Promise<unknown> {
    const result = await database.query<{ settings: unknown }>(
      "select settings from user_settings where user_id = $1",
      [userId],
    );
    return result.rows[0]?.settings;
  }

  /**
   * Merges each section named in the patch (`appearance`, `memory`) key by key
   * into the stored one. A section the patch leaves out is bound as SQL NULL
   * and stays exactly as stored, or absent on a first write.
   */
  async patchAppearance(
    userId: string,
    patch: UpdateUserSettingsRequest,
  ): Promise<unknown> {
    const parsed = updateUserSettingsRequestSchema.parse(patch);
    // Conflict handling locks the current row, including concurrent first writes.
    const result = await database.query<{ settings: unknown }>(
      `
      insert into user_settings (user_id, settings)
      values ($1, jsonb_strip_nulls(
        jsonb_build_object('appearance', $2::jsonb, 'memory', $3::jsonb)))
      on conflict (user_id) do update set
        settings = user_settings.settings
          || (case when $2::jsonb is null then '{}'::jsonb
            else jsonb_build_object('appearance',
              (case when jsonb_typeof(user_settings.settings->'appearance') = 'object'
                then user_settings.settings->'appearance' else '{}'::jsonb end) || $2::jsonb)
            end)
          || (case when $3::jsonb is null then '{}'::jsonb
            else jsonb_build_object('memory',
              (case when jsonb_typeof(user_settings.settings->'memory') = 'object'
                then user_settings.settings->'memory' else '{}'::jsonb end) || $3::jsonb)
            end),
        updated_at = now()
      returning settings
    `,
      [
        userId,
        parsed.appearance ? JSON.stringify(parsed.appearance) : null,
        parsed.memory ? JSON.stringify(parsed.memory) : null,
      ],
    );
    return result.rows[0]!.settings;
  }
}

export const userSettingsRepository = new UserSettingsRepository();
