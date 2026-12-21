/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Menu, Plus } from 'lucide-react';
import { AnimationQAStudio } from './components/animation-qa/index.ts';
import { AnimationShowcaseStudio } from './components/animation-showcase/index.ts';
import { AnimationStudio } from './components/animation-studio/index.ts';
import { ArtworkStudio, type CreateImportTab } from './components/artwork-studio/index.ts';
import {
  CharacterPlayground,
  type PlaygroundDisplayMode,
  shouldHideAppChromeForPlayground,
} from './components/character-playground/index.ts';
import { DirectionalSpriteStudio } from './components/directional-sprite/index.ts';
import { EnvironmentStudio } from './components/environment-studio/index.ts';
import { LayerStudio } from './components/layer-studio/index.ts';
import {
  NavigationDrawer,
  SECTION_PATH_MAP,
  getSectionMeta,
  resolveSectionFromPathname,
  type StudioSection,
} from './components/navigation/index.ts';
import { SaveRestorePanel } from './components/SaveRestorePanel.tsx';

export { SECTION_PATH_MAP, resolveSectionFromPathname, type StudioSection };

type LibrarySubSection = 'library_status' | 'encrypted_backups';

export default function App() {
  const [activeSection, setActiveSectionState] = useState<StudioSection>(() =>
    typeof window !== 'undefined'
      ? resolveSectionFromPathname(window.location.pathname)
      : 'artwork_studio',
  );
  const [librarySubSection, setLibrarySubSection] = useState<LibrarySubSection>('library_status');
  const [createPanelTrigger, setCreatePanelTrigger] = useState<{
    tab: CreateImportTab;
    nonce: number;
  } | null>(null);
  const [layerStudioSourceRequest, setLayerStudioSourceRequest] = useState<{
    assetId: string;
    versionId?: string;
    nonce: number;
  } | null>(null);
  const [libraryRefreshNonce, setLibraryRefreshNonce] = useState(0);
  const [studioRestoreNonce, setStudioRestoreNonce] = useState(0);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [playgroundDisplayMode, setPlaygroundDisplayMode] =
    useState<PlaygroundDisplayMode>('standard');
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);

  const closeDrawer = useCallback(() => {
    setIsDrawerOpen(false);
  }, []);

  const handlePlaygroundDisplayModeChange = useCallback((mode: PlaygroundDisplayMode) => {
    setPlaygroundDisplayMode(mode);
    if (mode === 'immersive') {
      setIsDrawerOpen(false);
    }
  }, []);

  const hideAppChrome = shouldHideAppChromeForPlayground(
    playgroundDisplayMode,
    activeSection === 'character_playground',
  );
  const isPlaygroundExpanded =
    activeSection === 'character_playground' && playgroundDisplayMode === 'expanded';

  const setActiveSection = (section: StudioSection) => {
    setActiveSectionState(section);
    if (typeof window !== 'undefined') {
      const targetPath = SECTION_PATH_MAP[section];
      if (window.location.pathname !== targetPath) {
        try {
          window.history.pushState({ section }, '', targetPath);
        } catch {
          // Ignore sandboxed history errors
        }
      }
    }
  };

  useEffect(() => {
    const onPopState = () => {
      setActiveSectionState(resolveSectionFromPathname(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleOpenNewArtwork = () => {
    setIsDrawerOpen(false);
    setActiveSection('artwork_studio');
    setCreatePanelTrigger((prev) => ({
      tab: 'import_png',
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  };

  const activeSectionMeta = getSectionMeta(activeSection);

  const handleOpenAssetInLayerStudio = (assetId: string, versionId: string) => {
    setLayerStudioSourceRequest((prev) => ({
      assetId,
      versionId,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
    setActiveSection('layer_studio');
  };

  return (
    <div className="min-h-screen bg-[#0b0f17] text-slate-100">
      <div className={hideAppChrome ? 'hidden' : undefined} aria-hidden={hideAppChrome || undefined}>
        <header
          inert={isDrawerOpen}
          className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#0d121c]/95 backdrop-blur-sm"
        >
        <div className="mx-auto flex h-[57px] max-w-[1440px] items-center justify-between gap-3 px-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => setIsDrawerOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={isDrawerOpen}
              aria-controls="workspace-navigation-drawer"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800/80 hover:text-white transition-colors focus-visible:outline-2 focus-visible:outline-indigo-400"
            >
              <Menu className="h-5 w-5" aria-hidden={true} />
            </button>

            <div className="flex min-w-0 flex-col sm:flex-row sm:items-center sm:gap-2.5">
              <button
                type="button"
                onClick={() => setActiveSection('artwork_studio')}
                className="min-w-0 truncate text-left text-[13px] sm:text-sm font-semibold leading-tight tracking-tight text-white hover:text-indigo-200 transition-colors focus-visible:outline-2 focus-visible:outline-indigo-400 rounded-sm"
              >
                RPG Development Generation 2
              </button>

              <span
                aria-hidden="true"
                className="hidden sm:inline shrink-0 text-sm text-slate-600"
              >
                /
              </span>
              <span
                aria-current="page"
                data-active-workspace={activeSection}
                className="min-w-0 truncate text-[11px] sm:text-sm font-medium leading-tight text-indigo-300"
              >
                {activeSectionMeta.label}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleOpenNewArtwork}
            aria-label="New Artwork"
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 sm:px-3.5 text-xs font-medium text-white hover:bg-indigo-500 transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-indigo-400"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden={true} />
            <span className="hidden sm:inline">New Artwork</span>
          </button>
        </div>
      </header>

        <NavigationDrawer
          id="workspace-navigation-drawer"
          isOpen={isDrawerOpen}
          activeSection={activeSection}
          onClose={closeDrawer}
          onSelectSection={setActiveSection}
          returnFocusRef={menuButtonRef}
        />
      </div>

      <main inert={isDrawerOpen}
        className={
          hideAppChrome
            ? 'w-full max-w-none p-0'
            : isPlaygroundExpanded
              ? 'mx-auto w-full max-w-[1920px] px-3 sm:px-5 py-4'
              : 'mx-auto max-w-7xl px-5 sm:px-6 py-8'
        }
      >
        <div className={activeSection === 'artwork_studio' ? 'block' : 'hidden'}>
          <ArtworkStudio
            key={studioRestoreNonce}
            createPanelTrigger={createPanelTrigger}
            libraryRefreshSignal={libraryRefreshNonce}
            onLibraryMutated={() => setLibraryRefreshNonce((n) => n + 1)}
            onOpenAssetInLayerStudio={handleOpenAssetInLayerStudio}
          />
        </div>

        <div className={activeSection === 'layer_studio' ? 'block' : 'hidden'}>
          <LayerStudio
            key={`layer-${studioRestoreNonce}`}
            initialSourceRequest={layerStudioSourceRequest}
            libraryRefreshSignal={libraryRefreshNonce}
            onLibraryMutated={() => setLibraryRefreshNonce((n) => n + 1)}
          />
        </div>

        <div className={activeSection === 'directional_sprites' ? 'block' : 'hidden'}>
          <DirectionalSpriteStudio
            key={`dir-${studioRestoreNonce}`}
            libraryRefreshSignal={libraryRefreshNonce}
          />
        </div>

        <div className={activeSection === 'animation_studio' ? 'block' : 'hidden'}>
          <AnimationStudio
            key={`anim-${studioRestoreNonce}`}
            libraryRefreshSignal={libraryRefreshNonce}
          />
        </div>

        <div className={activeSection === 'animation_showcase' ? 'block' : 'hidden'}>
          <AnimationShowcaseStudio
            key={`showcase-${studioRestoreNonce}`}
            libraryRefreshSignal={libraryRefreshNonce}
          />
        </div>

        <div className={activeSection === 'animation_qa' ? 'block' : 'hidden'}>
          <AnimationQAStudio
            key={`qa-${studioRestoreNonce}`}
            libraryRefreshSignal={libraryRefreshNonce}
          />
        </div>

        <div className={activeSection === 'environment_studio' ? 'block' : 'hidden'}>
          <EnvironmentStudio
            key={`env-${studioRestoreNonce}`}
            libraryRefreshSignal={libraryRefreshNonce}
          />
        </div>

        <div className={activeSection === 'character_playground' ? 'block' : 'hidden'}>
          <CharacterPlayground
            key={`playground-${studioRestoreNonce}`}
            libraryRefreshSignal={libraryRefreshNonce}
            isActive={activeSection === 'character_playground'}
            onDisplayModeChange={handlePlaygroundDisplayModeChange}
          />
        </div>

        {activeSection === 'library' && (
          <div className="space-y-6">
            <nav
              aria-label="Library subsections"
              className="inline-flex items-center gap-1 rounded-xl border border-slate-800 bg-[#0d121c] p-1"
            >
              <button
                type="button"
                onClick={() => setLibrarySubSection('library_status')}
                className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                  librarySubSection === 'library_status'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Library Status
              </button>
              <button
                type="button"
                onClick={() => setLibrarySubSection('encrypted_backups')}
                className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                  librarySubSection === 'encrypted_backups'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Encrypted Backups
              </button>
            </nav>

            <SaveRestorePanel
              embedded
              refreshSignal={libraryRefreshNonce}
              sectionFocus={librarySubSection === 'encrypted_backups' ? 'backup' : 'overview'}
              onLibraryRestored={() => {
                setLayerStudioSourceRequest(null);
                setCreatePanelTrigger(null);
                setStudioRestoreNonce((n) => n + 1);
                setLibraryRefreshNonce((n) => n + 1);
              }}
            />
          </div>
        )}
      </main>
    </div>
  );
}
