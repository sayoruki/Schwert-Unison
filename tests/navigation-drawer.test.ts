import fs from 'node:fs';
import path from 'node:path';
import { createRef } from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXPANDED_GROUPS,
  NAVIGATION_GROUPS,
  NavigationDrawer,
  SECTION_PATH_MAP,
  findGroupIdForSection,
  getSectionMeta,
  resolveSectionFromPathname,
  type StudioSection,
} from '../src/components/navigation/index.ts';

describe('Sliding Navigation Drawer & Route Preservation', () => {
  it('preserves all 9 exact registered routes without introducing unimplemented M5 routes', () => {
    expect(SECTION_PATH_MAP).toEqual({
      artwork_studio: '/',
      layer_studio: '/layer-studio',
      directional_sprites: '/directional-sprites',
      animation_studio: '/animation-studio',
      animation_showcase: '/showcase-studio',
      animation_qa: '/animation-qa',
      environment_studio: '/environment-studio',
      character_playground: '/character-playground',
      library: '/library',
    });

    const paths = Object.values(SECTION_PATH_MAP);
    expect(paths).not.toContain('/equipment-studio');
    expect(paths).not.toContain('/character-assembly');
    expect(paths).not.toContain('/npc-services');
    expect(paths).not.toContain('/diagnostics');
  });

  it('resolves exact, trailing-slash, root, and fallback pathnames identically', () => {
    for (const [section, route] of Object.entries(SECTION_PATH_MAP) as Array<
      [StudioSection, string]
    >) {
      expect(resolveSectionFromPathname(route)).toBe(section);
      if (route !== '/') {
        expect(resolveSectionFromPathname(`${route}/`)).toBe(section);
        expect(resolveSectionFromPathname(`${route}///`)).toBe(section);
      }
    }
    expect(resolveSectionFromPathname('/')).toBe('artwork_studio');
    expect(resolveSectionFromPathname('')).toBe('artwork_studio');
    expect(resolveSectionFromPathname('/nonexistent-route')).toBe('artwork_studio');
  });

  it('organizes strictly registered workspaces into the 4 approved groups with no duplicates', () => {
    expect(NAVIGATION_GROUPS.map((g) => g.label)).toEqual([
      'Assets & Gear',
      'Sprites & Motion',
      'Assembly & World',
      'QA & Library',
    ]);

    const items = NAVIGATION_GROUPS.flatMap((g) => g.items);
    const sections = items.map((i) => i.section);
    expect(new Set(sections).size).toBe(sections.length);
    expect(new Set(sections)).toEqual(new Set(Object.keys(SECTION_PATH_MAP)));

    for (const group of NAVIGATION_GROUPS) {
      expect(DEFAULT_EXPANDED_GROUPS[group.id]).toBe(true);
      for (const item of group.items) {
        expect(item.path).toBe(SECTION_PATH_MAP[item.section]);
        expect(findGroupIdForSection(item.section)).toBe(group.id);
        expect(getSectionMeta(item.section)).toEqual({
          label: item.label,
          groupLabel: group.label,
          path: item.path,
        });
      }
    }
  });

  it('renders open and closed drawer markup with ARIA, active highlight, and responsive widths', () => {
    const returnFocusRef = createRef<HTMLButtonElement>();

    const openHtml = renderToStaticMarkup(
      createElement(NavigationDrawer, {
        id: 'workspace-navigation-drawer',
        isOpen: true,
        activeSection: 'environment_studio',
        onClose: () => {},
        onSelectSection: () => {},
        returnFocusRef,
      }),
    );

    expect(openHtml).toContain('role="dialog"');
    expect(openHtml).toContain('aria-modal="true"');
    expect(openHtml).toContain('aria-label="Workspace navigation"');
    expect(openHtml).toContain('aria-label="Close navigation menu"');
    expect(openHtml).toContain('w-[88vw]');
    expect(openHtml).toContain('md:w-[280px]');
    expect(openHtml).toContain('xl:w-[300px]');
    expect(openHtml).toContain('translate-x-0');
    expect(openHtml).toContain('aria-current="page"');
    expect(openHtml).toContain('Environment Studio');
    expect(openHtml).toContain('Assets &amp; Gear');
    expect(openHtml).toContain('Sprites &amp; Motion');
    expect(openHtml).toContain('Assembly &amp; World');
    expect(openHtml).toContain('QA &amp; Library');
    expect(openHtml).not.toContain('Equipment Studio');
    expect(openHtml).not.toContain('Character Assembly');
    expect(openHtml).not.toContain('NPC Services');
    expect(openHtml).not.toContain('Diagnostics');

    const closedHtml = renderToStaticMarkup(
      createElement(NavigationDrawer, {
        id: 'workspace-navigation-drawer',
        isOpen: false,
        activeSection: 'artwork_studio',
        onClose: () => {},
        onSelectSection: () => {},
        returnFocusRef,
      }),
    );

    expect(closedHtml).toContain('aria-hidden="true"');
    expect(closedHtml).toContain('-translate-x-full');
    expect(closedHtml).toContain('pointer-events-none');
    expect(closedHtml).toContain('inert=""');
  });

  it('preserves hidden-DOM mounting, routing, history, and New Artwork contract in App.tsx', () => {
    const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');

    // No horizontal workspace <nav> inside <header>
    const headerMatch = appSource.match(/<header[\s\S]*?<\/header>/);
    expect(headerMatch).not.toBeNull();
    expect(headerMatch![0]).not.toContain('<nav');
    expect(headerMatch![0]).toContain('aria-label="Open navigation menu"');
    expect(headerMatch![0]).toContain('RPG Development Generation 2');
    expect(headerMatch![0]).toContain('New Artwork');
    expect(headerMatch![0]).toContain('inert={isDrawerOpen}');

    // Background interaction locked on <main> while modal drawer is open
    expect(appSource).toContain('<main inert={isDrawerOpen}');

    // Browser history & direct URL resolution preserved
    expect(appSource).toContain('window.history.pushState');
    expect(appSource).toContain("window.addEventListener('popstate'");
    expect(appSource).toContain('resolveSectionFromPathname');

    // All 8 studio workspaces stay persistently mounted via block / hidden
    const persistentSections: Array<[string, string]> = [
      ['artwork_studio', '<ArtworkStudio'],
      ['layer_studio', '<LayerStudio'],
      ['directional_sprites', '<DirectionalSpriteStudio'],
      ['animation_studio', '<AnimationStudio'],
      ['animation_showcase', '<AnimationShowcaseStudio'],
      ['animation_qa', '<AnimationQAStudio'],
      ['environment_studio', '<EnvironmentStudio'],
      ['character_playground', '<CharacterPlayground'],
    ];

    for (const [section, componentTag] of persistentSections) {
      expect(appSource).toContain(`activeSection === '${section}' ? 'block' : 'hidden'`);
      expect(appSource).toContain(componentTag);
    }

    // Restore-only keys preserved (no navigation-based remount keys)
    expect(appSource).toContain('key={studioRestoreNonce}');
    expect(appSource).toContain('key={`layer-${studioRestoreNonce}`}');
    expect(appSource).toContain('key={`dir-${studioRestoreNonce}`}');
    expect(appSource).toContain('key={`anim-${studioRestoreNonce}`}');
    expect(appSource).toContain('key={`showcase-${studioRestoreNonce}`}');
    expect(appSource).toContain('key={`qa-${studioRestoreNonce}`}');
    expect(appSource).toContain('key={`env-${studioRestoreNonce}`}');
    expect(appSource).toContain('key={`playground-${studioRestoreNonce}`}');

    // Existing Library rendering preserved
    expect(appSource).toContain("{activeSection === 'library' && (");
    expect(appSource).toContain('<SaveRestorePanel');
  });
});
