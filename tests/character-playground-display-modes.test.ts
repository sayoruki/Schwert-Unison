import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  PLAYGROUND_DISPLAY_MODES,
  PLAYGROUND_LOGICAL_HEIGHT,
  PLAYGROUND_LOGICAL_WIDTH,
  PlaygroundCanvas,
  PlaygroundControlsPanels,
  computeFittedCanvasSize,
  exitFullscreenSafe,
  getDefaultInspectorOpenForMode,
  getDisplayModeMeta,
  isEscapeKeyExitEligible,
  requestFullscreenSafe,
  resolveExitImmersiveMode,
  shouldHideAppChromeForPlayground,
  shouldRequestBrowserFullscreen,
} from '../src/components/character-playground/index.ts';
import { buildSmallRiversideHomesteadBlueprint } from '../src/environment-studio/index.ts';

function createBaseCanvasProps() {
  const mapRevision = buildSmallRiversideHomesteadBlueprint({
    nowIso: '2026-12-20T00:00:00.000Z',
  });
  return {
    mapRevision,
    definitionsLookup: {
      terrainSetsByRevisionId: {},
      objectsByRevisionId: {},
      structuresByRevisionId: {},
    },
    buffersBySha: {},
    characterLabel: 'Caelia Vane Test',
    visualFrame: null,
    movement: {
      worldX: 304,
      worldY: 368,
      elevationTier: 0,
      elevationPx: 0,
      speedPxPerSec: 120,
      testingEnabled: true,
      paused: false,
      facingDirectionId: 'S',
      isMoving: false,
    },
    collision: {
      collisionEnabled: true,
      groundAnchorX: 64,
      groundAnchorY: 115,
      spriteScale: 1,
      depthOffsetY: 0,
      footprint: {
        shape: 'rect' as const,
        offsetX: -12,
        offsetY: -6,
        width: 24,
        height: 8,
      },
    },
    camera: {
      mode: 'follow' as const,
      zoom: 1.5,
      freeCenterX: 304,
      freeCenterY: 368,
      smoothFollow: true,
      clampToMapBounds: true,
    },
    debug: {
      showDebugOverlay: true,
      showTileGrid: false,
      showCollisionBoxes: true,
      showElevationOverlay: false,
      showCharacterAnchorAndBounds: true,
    },
    onFreePanCamera: () => {},
    onZoomChange: () => {},
    onCameraModeChange: () => {},
    onResetCamera: () => {},
    onToggleTesting: () => {},
    onTogglePause: () => {},
    onResetToSpawn: () => {},
    onKeyVectorChange: () => {},
    onStepNudge: () => {},
    onDisplayModeChange: () => {},
    onExitImmersive: () => {},
    onCenterCharacter: () => {},
    onToggleGrid: () => {},
    onToggleDepthOverlay: () => {},
    onToggleInspector: () => {},
  };
}

describe('Character Playground Adaptive Display Modes', () => {
  it('defines the three display modes and enforces chrome-visibility invariants', () => {
    expect(PLAYGROUND_DISPLAY_MODES.map((m) => m.id)).toEqual([
      'standard',
      'expanded',
      'immersive',
    ]);
    expect(getDisplayModeMeta('standard').label).toBe('Standard Workspace');
    expect(getDisplayModeMeta('expanded').label).toBe('Expanded Viewport');
    expect(getDisplayModeMeta('immersive').label).toBe('Immersive Full Screen');

    // App header and navigation are hidden ONLY when Character Playground is active AND immersive
    expect(shouldHideAppChromeForPlayground('standard', true)).toBe(false);
    expect(shouldHideAppChromeForPlayground('expanded', true)).toBe(false);
    expect(shouldHideAppChromeForPlayground('immersive', true)).toBe(true);
    expect(shouldHideAppChromeForPlayground('immersive', false)).toBe(false);
    expect(shouldHideAppChromeForPlayground('expanded', false)).toBe(false);

    // Exiting immersive returns cleanly to the previous non-immersive mode
    expect(resolveExitImmersiveMode('standard')).toBe('standard');
    expect(resolveExitImmersiveMode('expanded')).toBe('expanded');
    expect(resolveExitImmersiveMode('immersive')).toBe('standard');

    // Default inspector visibility matches each display mode
    expect(getDefaultInspectorOpenForMode('standard')).toBe(true);
    expect(getDefaultInspectorOpenForMode('expanded')).toBe(false);
    expect(getDefaultInspectorOpenForMode('immersive')).toBe(false);

    // Native fullscreen is requested only on manual transition into immersive
    expect(shouldRequestBrowserFullscreen('standard', 'immersive')).toBe(true);
    expect(shouldRequestBrowserFullscreen('expanded', 'immersive')).toBe(true);
    expect(shouldRequestBrowserFullscreen('immersive', 'immersive')).toBe(false);
    expect(shouldRequestBrowserFullscreen('standard', 'expanded')).toBe(false);
    expect(shouldRequestBrowserFullscreen('expanded', 'standard')).toBe(false);
  });

  it('handles Fullscreen API availability, permission denial, success, and external exit safely', async () => {
    // Unavailable API -> graceful CSS fallback (returns false, never throws)
    expect(await requestFullscreenSafe(null, null)).toBe(false);
    expect(await requestFullscreenSafe({}, { fullscreenEnabled: true })).toBe(false);

    // Disabled fullscreen permission -> returns false without calling requestFullscreen
    const reqDisabled = vi.fn();
    expect(
      await requestFullscreenSafe(
        { requestFullscreen: reqDisabled },
        { fullscreenEnabled: false },
      ),
    ).toBe(false);
    expect(reqDisabled).not.toHaveBeenCalled();

    // Denied/rejected promise -> returns false cleanly
    const reqRejected = vi.fn().mockRejectedValue(new Error('Permission denied'));
    expect(
      await requestFullscreenSafe(
        { requestFullscreen: reqRejected },
        { fullscreenEnabled: true, fullscreenElement: null },
      ),
    ).toBe(false);
    expect(reqRejected).toHaveBeenCalledTimes(1);

    // Successful fullscreen entry
    const docMock: {
      fullscreenEnabled: boolean;
      fullscreenElement: Element | null;
      exitFullscreen: () => Promise<void>;
    } = {
      fullscreenEnabled: true,
      fullscreenElement: null,
      exitFullscreen: vi.fn(async () => {
        docMock.fullscreenElement = null;
      }),
    };
    const elMock = {
      requestFullscreen: vi.fn(async () => {
        docMock.fullscreenElement = {} as Element;
      }),
    };
    expect(await requestFullscreenSafe(elMock, docMock)).toBe(true);
    expect(await exitFullscreenSafe(docMock)).toBe(true);
    expect(docMock.exitFullscreen).toHaveBeenCalledTimes(1);

    // Already exited externally -> safe no-op
    expect(await exitFullscreenSafe(docMock)).toBe(false);
    expect(docMock.exitFullscreen).toHaveBeenCalledTimes(1);
  });

  it('exits immersive mode on Escape only when Character Playground is active and immersive', () => {
    expect(
      isEscapeKeyExitEligible({
        key: 'Escape',
        isPlaygroundActive: true,
        displayMode: 'immersive',
      }),
    ).toBe(true);
    expect(
      isEscapeKeyExitEligible({
        key: 'Escape',
        isPlaygroundActive: false,
        displayMode: 'immersive',
      }),
    ).toBe(false);
    expect(
      isEscapeKeyExitEligible({
        key: 'Escape',
        isPlaygroundActive: true,
        displayMode: 'expanded',
      }),
    ).toBe(false);
    expect(
      isEscapeKeyExitEligible({
        key: 'Escape',
        isPlaygroundActive: true,
        displayMode: 'standard',
      }),
    ).toBe(false);
    expect(
      isEscapeKeyExitEligible({
        key: 'Escape',
        isPlaygroundActive: true,
        displayMode: 'immersive',
        defaultPrevented: true,
      }),
    ).toBe(false);
    expect(
      isEscapeKeyExitEligible({
        key: 'KeyW',
        isPlaygroundActive: true,
        displayMode: 'immersive',
      }),
    ).toBe(false);
  });

  it('renders Standard, Expanded, and Immersive PlaygroundCanvas modes with all required controls', () => {
    const base = createBaseCanvasProps();

    const standardHtml = renderToStaticMarkup(
      createElement(PlaygroundCanvas, {
        ...base,
        displayMode: 'standard',
        isInspectorOpen: true,
      }),
    );
    expect(standardHtml).toContain('data-display-mode="standard"');
    expect(standardHtml).toContain('Testing Active');
    expect(standardHtml).toContain('aria-label="Zoom out playground camera"');
    expect(standardHtml).toContain('aria-label="Zoom in playground camera"');
    expect(standardHtml).toContain('aria-label="Center character"');
    expect(standardHtml).toContain('Reset Camera');
    expect(standardHtml).toContain('aria-label="Toggle tile grid"');
    expect(standardHtml).toContain('aria-label="Toggle depth overlay"');
    expect(standardHtml).toContain('aria-label="Toggle inspector"');
    expect(standardHtml).toContain('aria-label="Move Left"');
    expect(standardHtml).not.toContain('aria-label="Exit immersive full screen"');

    const expandedHtml = renderToStaticMarkup(
      createElement(PlaygroundCanvas, {
        ...base,
        displayMode: 'expanded',
        isInspectorOpen: false,
      }),
    );
    expect(expandedHtml).toContain('data-display-mode="expanded"');
    expect(expandedHtml).toContain('aspect-[800/540]');
    expect(expandedHtml).toContain('max-h-[calc(100dvh-14.5rem)]');
    expect(expandedHtml).toContain('data-logical-width="800"');
    expect(expandedHtml).toContain('data-logical-height="540"');
    expect(expandedHtml).not.toContain('max-w-full max-h-full w-auto h-auto');
    expect(expandedHtml).toContain('aria-label="Toggle inspector"');
    expect(expandedHtml).toContain('aria-label="Center character"');
    expect(expandedHtml).not.toContain('aria-label="Exit immersive full screen"');

    const immersiveHtml = renderToStaticMarkup(
      createElement(PlaygroundCanvas, {
        ...base,
        displayMode: 'immersive',
        isInspectorOpen: false,
        fullscreenFallbackActive: true,
      }),
    );
    expect(immersiveHtml).toContain('data-display-mode="immersive"');
    expect(immersiveHtml).toContain('role="toolbar"');
    expect(immersiveHtml).toContain('aria-label="Immersive playground floating controls"');
    expect(immersiveHtml).toContain('aria-label="Exit immersive full screen"');
    expect(immersiveHtml).toContain('aria-label="Display mode"');
    expect(immersiveHtml).toContain('aria-label="Zoom out playground camera"');
    expect(immersiveHtml).toContain('aria-label="Zoom in playground camera"');
    expect(immersiveHtml).toContain('aria-label="Center character"');
    expect(immersiveHtml).toContain('aria-label="Reset camera"');
    expect(immersiveHtml).toContain('aria-label="Toggle tile grid"');
    expect(immersiveHtml).toContain('aria-label="Toggle depth overlay"');
    expect(immersiveHtml).toContain('aria-label="Toggle inspector"');
    expect(immersiveHtml).toContain('Viewport fullscreen fallback');
    expect(immersiveHtml).toContain('aspect-[800/540]');
    expect(immersiveHtml).toContain('image-rendering:pixelated');
    expect(immersiveHtml).toContain('data-logical-width="800"');
    expect(immersiveHtml).toContain('data-logical-height="540"');
    expect(immersiveHtml).not.toContain('max-h-full max-w-full w-auto h-auto');
    expect(immersiveHtml).toContain('flex-wrap');
    // Exactly one zoom-in and one zoom-out control (no duplicate camera toolbars)
    expect(
      (immersiveHtml.match(/aria-label="Zoom in playground camera"/g) ?? []).length,
    ).toBe(1);
    expect(
      (immersiveHtml.match(/aria-label="Zoom out playground camera"/g) ?? []).length,
    ).toBe(1);

    // Compact overlay inspector variant renders cleanly with flexible scrolling
    const overlayInspectorHtml = renderToStaticMarkup(
      createElement(PlaygroundControlsPanels, {
        compactOverlay: true,
        maps: [],
        mapPin: {
          source: 'canonical_homestead_baseline',
          mapId: 'map-small-riverside-homestead',
          revisionId: 'maprev-homestead-1',
          revisionNumber: 1,
          title: 'Small Riverside Homestead',
        },
        onSelectMapRevision: () => {},
        capability: null,
        movement: base.movement,
        collision: base.collision,
        camera: base.camera,
        animationState: {
          selectedCategory: 'idle',
          isPlaying: false,
          speedScale: 1,
          manualFrameIndex: 0,
        },
        debug: base.debug,
        visualFrame: null,
        pointEvalSummary: {
          walkable: true,
          mode: 'walkable',
          source: 'default_ground',
          onRampId: null,
          activeElevationRegionId: null,
        },
        depthDebug: null,
        eventLog: [],
        onMovementChange: () => {},
        onCollisionChange: () => {},
        onCameraChange: () => {},
        onResetCamera: () => {},
        onAnimationChange: () => {},
        onStepAnimationFrame: () => {},
        onSelectDirection: () => {},
        onDebugChange: () => {},
        onClearEventLog: () => {},
      }),
    );
    expect(overlayInspectorHtml).toContain('flex-1 min-h-0');
    expect(overlayInspectorHtml).toContain('h-full');
  });

  it('preserves default standard mode, non-remounting sibling structure, and App chrome isolation', () => {
    const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    const pgSource = fs.readFileSync(
      path.resolve(
        process.cwd(),
        'src/components/character-playground/CharacterPlayground.tsx',
      ),
      'utf8',
    );

    // Opening Character Playground never auto-activates expanded or immersive
    expect(appSource).toContain("useState<PlaygroundDisplayMode>('standard')");
    expect(pgSource).toContain("useState<PlaygroundDisplayMode>('standard')");

    // App hides header & drawer only when activeSection === 'character_playground' && immersive
    expect(appSource).toContain('shouldHideAppChromeForPlayground(');
    expect(appSource).toContain("activeSection === 'character_playground'");
    expect(appSource).toContain('hideAppChrome ? \'hidden\' : undefined');

    // CharacterPlayground keeps persistent mount key and receives isActive
    expect(appSource).toContain('key={`playground-${studioRestoreNonce}`}');
    expect(appSource).toContain('isActive={activeSection === \'character_playground\'}');

    // Children remain unconditionally mounted (CSS hidden toggle, no conditional unmount/remount)
    expect(pgSource).toContain("className={isStandard ? 'space-y-4 min-w-0' : 'hidden'}");
    expect(pgSource).toContain('<PlaygroundCanvas');
    expect(pgSource).toContain('<PlaygroundControlsPanels');
    expect(pgSource).toContain('!isInspectorOpen');

    // Fullscreen external exit + Escape key listener + leave-while-immersive guard present
    expect(pgSource).toContain("document.addEventListener('fullscreenchange'");
    expect(pgSource).toContain("window.addEventListener('keydown'");
    expect(pgSource).toContain('isEscapeKeyExitEligible');
    expect(pgSource).toContain('if (!isActive && displayModeRef.current === \'immersive\')');
    expect(pgSource).toContain('fixed inset-0 z-40 flex h-[100dvh] w-screen max-w-none flex-col overflow-hidden');
  });

  it('scales canvas proportionally both UP and DOWN while preserving logical 800x540 aspect ratio', () => {
    const logicalRatio = PLAYGROUND_LOGICAL_WIDTH / PLAYGROUND_LOGICAL_HEIGHT;
    const cases = [
      { label: '320x420', availW: 312, availH: 420, expectScaleGt1: false },
      { label: '390x700', availW: 382, availH: 700, expectScaleGt1: false },
      { label: '768x920', availW: 756, availH: 920, expectScaleGt1: false },
      { label: '1280x630', availW: 1268, availH: 630, expectScaleGt1: true },
      { label: '1920x990', availW: 1908, availH: 990, expectScaleGt1: true },
    ];

    for (const tc of cases) {
      const fitted = computeFittedCanvasSize({
        availableWidth: tc.availW,
        availableHeight: tc.availH,
      });
      expect(fitted.width).toBeGreaterThan(0);
      expect(fitted.height).toBeGreaterThan(0);
      expect(fitted.width).toBeLessThanOrEqual(tc.availW);
      expect(fitted.height).toBeLessThanOrEqual(tc.availH);
      expect(Math.abs(fitted.width / fitted.height - logicalRatio)).toBeLessThan(0.01);
      if (tc.expectScaleGt1) {
        expect(fitted.scale).toBeGreaterThan(1);
        expect(fitted.width).toBeGreaterThan(PLAYGROUND_LOGICAL_WIDTH);
        expect(fitted.height).toBeGreaterThan(PLAYGROUND_LOGICAL_HEIGHT);
      } else {
        expect(fitted.scale).toBeLessThan(1);
      }
      // Must touch at least one axis edge (within 1px floor rounding)
      expect(fitted.width >= tc.availW - 1 || fitted.height >= tc.availH - 1).toBe(true);
    }

    // Degenerate container sizes return zero cleanly
    expect(computeFittedCanvasSize({ availableWidth: 0, availableHeight: 500 })).toEqual({
      width: 0,
      height: 0,
      scale: 0,
    });
    expect(computeFittedCanvasSize({ availableWidth: -10, availableHeight: 100 })).toEqual({
      width: 0,
      height: 0,
      scale: 0,
    });
  });
});
