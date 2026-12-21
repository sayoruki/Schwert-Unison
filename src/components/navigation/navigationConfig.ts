/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ComponentType } from 'react';
import {
  Compass,
  Database,
  Film,
  Gamepad2,
  Image,
  Layers,
  Map as MapIcon,
  PlaySquare,
  ShieldCheck,
} from 'lucide-react';

export type StudioSection =
  | 'artwork_studio'
  | 'layer_studio'
  | 'directional_sprites'
  | 'animation_studio'
  | 'animation_showcase'
  | 'animation_qa'
  | 'environment_studio'
  | 'character_playground'
  | 'library';

export const SECTION_PATH_MAP: Record<StudioSection, string> = {
  artwork_studio: '/',
  layer_studio: '/layer-studio',
  directional_sprites: '/directional-sprites',
  animation_studio: '/animation-studio',
  animation_showcase: '/showcase-studio',
  animation_qa: '/animation-qa',
  environment_studio: '/environment-studio',
  character_playground: '/character-playground',
  library: '/library',
};

export function resolveSectionFromPathname(pathname: string): StudioSection {
  const clean = pathname.replace(/\/+$/, '') || '/';
  for (const [sec, route] of Object.entries(SECTION_PATH_MAP) as Array<[StudioSection, string]>) {
    if (route === clean) return sec;
  }
  return 'artwork_studio';
}

export type NavigationGroupId =
  | 'assets_and_gear'
  | 'sprites_and_motion'
  | 'assembly_and_world'
  | 'qa_and_library';

export interface NavigationItem {
  section: StudioSection;
  label: string;
  path: string;
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
}

export interface NavigationGroup {
  id: NavigationGroupId;
  label: string;
  items: NavigationItem[];
}

/**
 * Approved four-group navigation structure containing strictly the
 * workspaces that are actually implemented and registered in this repository.
 * Unimplemented future M5 destinations are intentionally omitted.
 */
export const NAVIGATION_GROUPS: NavigationGroup[] = [
  {
    id: 'assets_and_gear',
    label: 'Assets & Gear',
    items: [
      {
        section: 'artwork_studio',
        label: 'Artwork Studio',
        path: SECTION_PATH_MAP.artwork_studio,
        icon: Image,
      },
      {
        section: 'layer_studio',
        label: 'Layer Studio',
        path: SECTION_PATH_MAP.layer_studio,
        icon: Layers,
      },
    ],
  },
  {
    id: 'sprites_and_motion',
    label: 'Sprites & Motion',
    items: [
      {
        section: 'directional_sprites',
        label: 'Directional Sprites',
        path: SECTION_PATH_MAP.directional_sprites,
        icon: Compass,
      },
      {
        section: 'animation_studio',
        label: 'Animation Studio',
        path: SECTION_PATH_MAP.animation_studio,
        icon: Film,
      },
      {
        section: 'animation_showcase',
        label: 'Showcase Studio',
        path: SECTION_PATH_MAP.animation_showcase,
        icon: PlaySquare,
      },
    ],
  },
  {
    id: 'assembly_and_world',
    label: 'Assembly & World',
    items: [
      {
        section: 'environment_studio',
        label: 'Environment Studio',
        path: SECTION_PATH_MAP.environment_studio,
        icon: MapIcon,
      },
      {
        section: 'character_playground',
        label: 'Character Playground',
        path: SECTION_PATH_MAP.character_playground,
        icon: Gamepad2,
      },
    ],
  },
  {
    id: 'qa_and_library',
    label: 'QA & Library',
    items: [
      {
        section: 'animation_qa',
        label: 'Animation QA',
        path: SECTION_PATH_MAP.animation_qa,
        icon: ShieldCheck,
      },
      {
        section: 'library',
        label: 'Library',
        path: SECTION_PATH_MAP.library,
        icon: Database,
      },
    ],
  },
];

export const DEFAULT_EXPANDED_GROUPS: Record<NavigationGroupId, boolean> = {
  assets_and_gear: true,
  sprites_and_motion: true,
  assembly_and_world: true,
  qa_and_library: true,
};

export function findGroupIdForSection(section: StudioSection): NavigationGroupId | null {
  for (const group of NAVIGATION_GROUPS) {
    if (group.items.some((item) => item.section === section)) {
      return group.id;
    }
  }
  return null;
}

export function getSectionMeta(section: StudioSection): {
  label: string;
  groupLabel: string;
  path: string;
} {
  for (const group of NAVIGATION_GROUPS) {
    const match = group.items.find((item) => item.section === section);
    if (match) {
      return {
        label: match.label,
        groupLabel: group.label,
        path: match.path,
      };
    }
  }
  return {
    label: 'Artwork Studio',
    groupLabel: 'Assets & Gear',
    path: SECTION_PATH_MAP.artwork_studio,
  };
}
