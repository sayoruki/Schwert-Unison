/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { AnimationQAStudio } from './components/animation-qa/index.ts';
import { AnimationShowcaseStudio } from './components/animation-showcase/index.ts';
import { AnimationStudio } from './components/animation-studio/index.ts';
import { ArtworkStudio, type CreateImportTab } from './components/artwork-studio/index.ts';
import { CharacterPlayground } from './components/character-playground/index.ts';
import { DirectionalSpriteStudio } from './components/directional-sprite/index.ts';
import { EnvironmentStudio } from './components/environment-studio/index.ts';
import { LayerStudio } from './components/layer-studio/index.ts';
import { SaveRestorePanel } from './components/SaveRestorePanel.tsx';

type StudioSection =
  | 'artwork_studio'
  | 'layer_studio'
  | 'directional_sprites'
  | 'animation_studio'
  | 'animation_showcase'
  | 'animation_qa'
  | 'environment_studio'
  | 'character_playground'
  | 'library';

type LibrarySubSection = 'library_status' | 'encrypted_backups';

const SECTION_PATH_MAP: Record<StudioSection, string> = {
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

function resolveSectionFromPathname(pathname: string): StudioSection {
  const clean = pathname.replace(/\/+$/, '') || '/';
  for (const [sec, route] of Object.entries(SECTION_PATH_MAP) as Array<[StudioSection, string]>) {
    if (route === clean) return sec;
  }
  return 'artwork_studio';
}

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
    setActiveSection('artwork_studio');
    setCreatePanelTrigger((prev) => ({
      tab: 'import_png',
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  };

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
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#0d121c]/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-2 xl:gap-2.5 2xl:gap-4 px-3.5 sm:px-5 py-3">
          <button
            type="button"
            onClick={() => setActiveSection('artwork_studio')}
            className="text-left text-xs 2xl:text-sm font-semibold tracking-tight text-white whitespace-nowrap shrink-0 hover:text-indigo-200 transition-colors"
          >
            RPG Development Generation 2
          </button>

          <nav
            aria-label="Studio modules"
            className="flex items-center gap-1.5 xl:gap-2.5 2xl:gap-3 text-xs font-medium"
          >
            <button
              type="button"
              onClick={() => setActiveSection('artwork_studio')}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeSection === 'artwork_studio'
                  ? 'text-white border-b-2 border-indigo-400'
                  : 'text-slate-400 border-b-2 border-transparent hover:text-slate-100'
              }`}
            >
              Artwork Studio
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('layer_studio')}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeSection === 'layer_studio'
                  ? 'text-white border-b-2 border-indigo-400'
                  : 'text-slate-400 border-b-2 border-transparent hover:text-slate-100'
              }`}
            >
              Layer Studio
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('directional_sprites')}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeSection === 'directional_sprites'
                  ? 'text-white border-b-2 border-indigo-400'
                  : 'text-slate-400 border-b-2 border-transparent hover:text-slate-100'
              }`}
            >
              Directional Sprites
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('animation_studio')}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeSection === 'animation_studio'
                  ? 'text-white border-b-2 border-indigo-400'
                  : 'text-slate-400 border-b-2 border-transparent hover:text-slate-100'
              }`}
            >
              Animation Studio
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('animation_showcase')}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeSection === 'animation_showcase'
                  ? 'text-white border-b-2 border-indigo-400'
                  : 'text-slate-400 border-b-2 border-transparent hover:text-slate-100'
              }`}
            >
              Showcase Studio
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('animation_qa')}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeSection === 'animation_qa'
                  ? 'text-white border-b-2 border-indigo-400'
                  : 'text-slate-400 border-b-2 border-transparent hover:text-slate-100'
              }`}
            >
              Animation QA
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('environment_studio')}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeSection === 'environment_studio'
                  ? 'text-white border-b-2 border-indigo-400'
                  : 'text-slate-400 border-b-2 border-transparent hover:text-slate-100'
              }`}
            >
              Environment Studio
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('character_playground')}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeSection === 'character_playground'
                  ? 'text-white border-b-2 border-indigo-400'
                  : 'text-slate-400 border-b-2 border-transparent hover:text-slate-100'
              }`}
            >
              Character Playground
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('library')}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors ${
                activeSection === 'library'
                  ? 'text-white border-b-2 border-indigo-400'
                  : 'text-slate-400 border-b-2 border-transparent hover:text-slate-100'
              }`}
            >
              Library
            </button>
          </nav>

          <button
            type="button"
            onClick={handleOpenNewArtwork}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-indigo-400"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New Artwork</span>
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-5 sm:px-6 py-8">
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
