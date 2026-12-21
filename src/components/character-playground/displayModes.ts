export type PlaygroundDisplayMode = 'standard' | 'expanded' | 'immersive';

export interface PlaygroundDisplayModeMeta {
  id: PlaygroundDisplayMode;
  label: string;
  shortLabel: string;
  description: string;
}

export const PLAYGROUND_DISPLAY_MODES: readonly PlaygroundDisplayModeMeta[] = [
  {
    id: 'standard',
    label: 'Standard Workspace',
    shortLabel: 'Standard',
    description: 'Retain the application header, navigation, and all Character Playground panels.',
  },
  {
    id: 'expanded',
    label: 'Expanded Viewport',
    shortLabel: 'Expanded',
    description: 'Collapse side panels for a larger stage while keeping the header and navigation.',
  },
  {
    id: 'immersive',
    label: 'Immersive Full Screen',
    shortLabel: 'Full Screen',
    description: 'Fill the browser viewport, hiding the header and navigation with floating controls.',
  },
] as const;

export function getDisplayModeMeta(mode: PlaygroundDisplayMode): PlaygroundDisplayModeMeta {
  return (
    PLAYGROUND_DISPLAY_MODES.find((entry) => entry.id === mode) ??
    PLAYGROUND_DISPLAY_MODES[0]
  );
}

/**
 * Application header and navigation drawer are hidden ONLY while Character Playground
 * is the active workspace AND immersive mode was manually activated.
 */
export function shouldHideAppChromeForPlayground(
  mode: PlaygroundDisplayMode,
  isPlaygroundActive: boolean,
): boolean {
  return isPlaygroundActive && mode === 'immersive';
}

/**
 * Computes the next non-immersive mode to restore when exiting immersive mode.
 */
export function resolveExitImmersiveMode(
  previousMode: PlaygroundDisplayMode,
): Exclude<PlaygroundDisplayMode, 'immersive'> {
  return previousMode === 'expanded' ? 'expanded' : 'standard';
}

/**
 * Computes the default inspector visibility when switching display modes.
 */
export function getDefaultInspectorOpenForMode(mode: PlaygroundDisplayMode): boolean {
  return mode === 'standard';
}

export function shouldRequestBrowserFullscreen(
  currentMode: PlaygroundDisplayMode,
  nextMode: PlaygroundDisplayMode,
): boolean {
  return currentMode !== 'immersive' && nextMode === 'immersive';
}

export interface FullscreenDocumentLike {
  fullscreenEnabled?: boolean;
  fullscreenElement?: Element | null;
  exitFullscreen?: () => Promise<void> | void;
}

export interface FullscreenElementLike {
  requestFullscreen?: () => Promise<void> | void;
}

/**
 * Attempts to enter native browser fullscreen for the given element.
 * Returns true if native fullscreen was entered; returns false cleanly
 * when the API is unavailable, blocked, or denied so callers can rely on
 * the CSS-expanded full-viewport fallback.
 */
export async function requestFullscreenSafe(
  element: FullscreenElementLike | null | undefined,
  doc: FullscreenDocumentLike | null | undefined =
    typeof document !== 'undefined' ? document : null,
): Promise<boolean> {
  if (!element || typeof element.requestFullscreen !== 'function') {
    return false;
  }
  if (doc && doc.fullscreenEnabled === false) {
    return false;
  }
  try {
    await element.requestFullscreen();
    if (doc && 'fullscreenElement' in doc) {
      return Boolean(doc.fullscreenElement);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Exits native browser fullscreen if active. Safe to call when fullscreen
 * is unsupported, already exited externally, or rejected.
 */
export async function exitFullscreenSafe(
  doc: FullscreenDocumentLike | null | undefined =
    typeof document !== 'undefined' ? document : null,
): Promise<boolean> {
  if (!doc || !doc.fullscreenElement || typeof doc.exitFullscreen !== 'function') {
    return false;
  }
  try {
    await doc.exitFullscreen();
    return true;
  } catch {
    return false;
  }
}

export function isEscapeKeyExitEligible(params: {
  key: string;
  isPlaygroundActive: boolean;
  displayMode: PlaygroundDisplayMode;
  defaultPrevented?: boolean;
}): boolean {
  return (
    params.key === 'Escape' &&
    params.isPlaygroundActive &&
    params.displayMode === 'immersive' &&
    !params.defaultPrevented
  );
}

export const PLAYGROUND_LOGICAL_WIDTH = 800;
export const PLAYGROUND_LOGICAL_HEIGHT = 540;

export interface FittedCanvasSize {
  width: number;
  height: number;
  scale: number;
}

/**
 * Computes the largest CSS presentation size that fits strictly inside
 * availableWidth × availableHeight while preserving the logical game canvas
 * aspect ratio without stretching or distortion. Scales BOTH up (on large
 * desktop viewports) and down (on narrow mobile viewports).
 */
export function computeFittedCanvasSize(params: {
  availableWidth: number;
  availableHeight: number;
  logicalWidth?: number;
  logicalHeight?: number;
}): FittedCanvasSize {
  const logicalWidth = params.logicalWidth ?? PLAYGROUND_LOGICAL_WIDTH;
  const logicalHeight = params.logicalHeight ?? PLAYGROUND_LOGICAL_HEIGHT;
  const safeAvailW = Math.max(0, Math.floor(params.availableWidth));
  const safeAvailH = Math.max(0, Math.floor(params.availableHeight));

  if (safeAvailW <= 0 || safeAvailH <= 0 || logicalWidth <= 0 || logicalHeight <= 0) {
    return { width: 0, height: 0, scale: 0 };
  }

  const scale = Math.min(safeAvailW / logicalWidth, safeAvailH / logicalHeight);
  const width = Math.max(1, Math.floor(logicalWidth * scale));
  const height = Math.max(1, Math.floor(logicalHeight * scale));
  return { width, height, scale };
}
