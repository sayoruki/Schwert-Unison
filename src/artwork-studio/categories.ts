import { z } from 'zod';
import { AssetKindSchema, NonEmptyIdSchema } from '../contracts/common.ts';
import type { AssetKind } from '../contracts/common.ts';

export const ArtworkCategorySchema = z.object({
  id: NonEmptyIdSchema,
  label: z.string().trim().min(1).max(80),
  defaultAssetKind: AssetKindSchema,
  description: z.string().max(240).default(''),
  builtIn: z.boolean().default(false),
});

export type ArtworkCategory = z.infer<typeof ArtworkCategorySchema>;

export const CreateCustomCategoryInputSchema = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  label: z.string().trim().min(1).max(80),
  defaultAssetKind: AssetKindSchema.default('prop'),
  description: z.string().max(240).default(''),
});

export type CreateCustomCategoryInput = z.infer<typeof CreateCustomCategoryInputSchema>;

export const CUSTOM_CATEGORIES_SETTING_KEY = 'artwork_studio.custom_categories';

export const DEFAULT_UNIVERSAL_ARTWORK_CATEGORIES: readonly ArtworkCategory[] = [
  {
    id: 'character_artwork',
    label: 'Character artwork',
    defaultAssetKind: 'character_body',
    description: 'Player-facing heroes, portraits, and character illustrations',
    builtIn: true,
  },
  {
    id: 'npc_artwork',
    label: 'NPC artwork',
    defaultAssetKind: 'npc',
    description: 'Non-player townsfolk, merchants, and dialogue companions',
    builtIn: true,
  },
  {
    id: 'monster_artwork',
    label: 'Monster artwork',
    defaultAssetKind: 'monster',
    description: 'Creatures, enemies, bosses, and encounter variants',
    builtIn: true,
  },
  {
    id: 'props_and_objects',
    label: 'Props and objects',
    defaultAssetKind: 'prop',
    description: 'Chests, furniture, barrels, switches, and interactive objects',
    builtIn: true,
  },
  {
    id: 'weapons',
    label: 'Weapons',
    defaultAssetKind: 'equipment',
    description: 'Swords, bows, staves, daggers, and combat armaments',
    builtIn: true,
  },
  {
    id: 'shields',
    label: 'Shields',
    defaultAssetKind: 'equipment',
    description: 'Bucklers, kite shields, tower shields, and off-hand guards',
    builtIn: true,
  },
  {
    id: 'armor_and_clothing',
    label: 'Armor and clothing',
    defaultAssetKind: 'equipment',
    description: 'Tunics, cloaks, plates, boots, and wearable gear',
    builtIn: true,
  },
  {
    id: 'hair',
    label: 'Hair',
    defaultAssetKind: 'character_part',
    description: 'Standalone hairstyles and head accessories',
    builtIn: true,
  },
  {
    id: 'buildings',
    label: 'Buildings',
    defaultAssetKind: 'prop',
    description: 'Cottages, shrines, towers, gates, and architectural exteriors',
    builtIn: true,
  },
  {
    id: 'environment_artwork',
    label: 'Environment artwork',
    defaultAssetKind: 'prop',
    description: 'Trees, rocks, cliffs, flora, and scenic environment landmarks',
    builtIn: true,
  },
  {
    id: 'terrain_and_tiles',
    label: 'Terrain and tiles',
    defaultAssetKind: 'terrain_tile',
    description: 'Ground tiles, autotiles, cliffs, floors, and water sheets',
    builtIn: true,
  },
  {
    id: 'ui_icons',
    label: 'UI icons',
    defaultAssetKind: 'ui_icon',
    description: 'Inventory icons, status emblems, and HUD graphics',
    builtIn: true,
  },
  {
    id: 'effects_and_misc',
    label: 'Effects and miscellaneous artwork',
    defaultAssetKind: 'vfx',
    description: 'Spell bursts, particles, overlays, and standalone artwork',
    builtIn: true,
  },
] as const;

export function normalizeCategoryId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned.slice(0, 80);
}

export function formatCategoryDisplayLabel(categoryId: string, catalog?: readonly ArtworkCategory[]): string {
  const found = catalog?.find((c) => c.id === categoryId);
  if (found) return found.label;
  return categoryId
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function mergeArtworkCategories(
  customCategories: readonly ArtworkCategory[],
  discoveredCategoryIds: readonly string[] = [],
  assetKindByDiscovered?: Record<string, AssetKind>,
): ArtworkCategory[] {
  const byId = new Map<string, ArtworkCategory>();
  for (const cat of DEFAULT_UNIVERSAL_ARTWORK_CATEGORIES) {
    byId.set(cat.id, cat);
  }
  for (const custom of customCategories) {
    const existing = byId.get(custom.id);
    if (existing?.builtIn) {
      continue;
    }
    byId.set(custom.id, { ...custom, builtIn: false });
  }
  for (const rawId of discoveredCategoryIds) {
    const trimmed = rawId.trim();
    if (!trimmed || byId.has(trimmed)) continue;
    byId.set(trimmed, {
      id: trimmed,
      label: formatCategoryDisplayLabel(trimmed),
      defaultAssetKind: assetKindByDiscovered?.[trimmed] ?? 'prop',
      description: 'Imported library logical category',
      builtIn: false,
    });
  }
  return Array.from(byId.values());
}
