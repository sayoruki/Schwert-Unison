import type { AlphaProfile } from '../contracts/common.ts';

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface PixelPoint {
  x: number;
  y: number;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PixelBuffer {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export type PixelToolId =
  | 'pencil'
  | 'eraser'
  | 'eyedropper'
  | 'fill'
  | 'line'
  | 'rect'
  | 'select';

export type CanvasBackgroundMode = 'checkerboard' | 'dark' | 'mid_gray' | 'light';

export interface AlphaInspectionSummary {
  totalPixels: number;
  transparentPixels: number;
  opaquePixels: number;
  semiTransparentPixels: number;
  minAlpha: number;
  maxAlpha: number;
  hasTransparency: boolean;
  hasSemiTransparency: boolean;
  effectiveAlphaProfile: AlphaProfile;
}

export interface PixelEditStrokeOptions {
  sourceAlphaProfile: AlphaProfile;
  preserveBinaryAlpha?: boolean;
  selection?: PixelRect | null;
}

export interface PixelHistoryState {
  undoStack: Uint8ClampedArray[];
  redoStack: Uint8ClampedArray[];
  savedSnapshot: Uint8ClampedArray;
  maxSteps: number;
}

export interface PixelEditorAssetContext {
  mode: 'existing_version' | 'new_asset';
  assetId?: string;
  slug?: string;
  versionId?: string;
  semver?: string;
  assetKind?: string;
  logicalCategory?: string;
  sourceFileOriginalName?: string;
}

export interface PixelEditorSavePayload {
  width: number;
  height: number;
  pngBytes: Uint8Array;
  sourceAlphaProfile: AlphaProfile;
  effectiveAlphaProfile: AlphaProfile;
  alphaChangedFromSource: boolean;
  alphaSummary: AlphaInspectionSummary;
  notes?: string;
}
