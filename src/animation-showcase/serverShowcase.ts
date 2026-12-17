import type { SqliteLibraryRepository } from '../storage/sqlite/SqliteLibraryRepository.ts';
import {
  ANIMATION_SHOWCASE_SETTINGS_KEY,
  type ShowcasePreferences,
  ShowcasePreferencesSchema,
  createDefaultShowcasePreferences,
} from './types.ts';

/**
 * Reads user presentation preferences for Animation Showcase Studio from SQLite library_settings.
 * Never reads or writes canonical animation or directional sprite records.
 */
export function getShowcasePreferencesFromSettings(
  repository: SqliteLibraryRepository,
): ShowcasePreferences {
  const settings = repository.getAllSettings();
  const raw = settings[ANIMATION_SHOWCASE_SETTINGS_KEY];
  if (!raw) {
    return createDefaultShowcasePreferences();
  }
  const parsed = ShowcasePreferencesSchema.safeParse(raw);
  return parsed.success ? parsed.data : createDefaultShowcasePreferences();
}

/**
 * Persists user presentation preferences for Animation Showcase Studio additively into library_settings.
 */
export function saveShowcasePreferencesInSettings(
  repository: SqliteLibraryRepository,
  input: ShowcasePreferences,
): ShowcasePreferences {
  const normalized = ShowcasePreferencesSchema.parse({
    ...input,
    updatedAt: new Date().toISOString(),
  });
  repository.setSetting(ANIMATION_SHOWCASE_SETTINGS_KEY, normalized);
  return normalized;
}
