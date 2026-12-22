import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Columns2, Maximize2, RefreshCw, RotateCcw, Save, Square } from 'lucide-react';
import {
  CAELIA_64_QA_DISPLAY_NAME,
  DEFAULT_PLAYGROUND_SESSION_ID,
  type DisposableDirectionalPreview,
  type PlaygroundDepthDebugSummary,
  type PlaygroundEventKind,
  type PlaygroundSessionRecord,
  buildDisposableBuffersMap,
  buildDisposablePreviewCapabilityReport,
  canSavePlaygroundSessionWithQaState,
  evaluateCharacterFootprint,
  getDisposablePreviewAvailableDirections,
  inspectCharacterCapabilities,
  isInMemoryPreviewBlobKey,
  resolveDisposablePreviewVisualFrame,
  resolvePlaygroundCharacterFrame,
  stepCharacterMovement,
} from '../../character-playground/index.ts';
import type {
  PlaygroundCatalogCharacterEntry,
  PlaygroundCatalogMapOption,
  PlaygroundDependencyCheckReport,
} from '../../character-playground/serverPlayground.ts';
import {
  type MapDefinitionsLookup,
  type MapRevision,
  buildSmallRiversideHomesteadBlueprint,
} from '../../environment-studio/index.ts';
import { type PixelBuffer, decodePngBlobToPixelBuffer } from '../../pixel-editor/index.ts';
import { CapabilityInspectorCard } from './CapabilityInspectorCard.tsx';
import { CharacterSelectorPanel } from './CharacterSelectorPanel.tsx';
import { DisposablePreviewPanel } from './DisposablePreviewPanel.tsx';
import { PlaygroundCanvas } from './PlaygroundCanvas.tsx';
import { PlaygroundControlsPanels } from './PlaygroundControlsPanels.tsx';
import {
  PLAYGROUND_DISPLAY_MODES,
  type PlaygroundDisplayMode,
  exitFullscreenSafe,
  getDefaultInspectorOpenForMode,
  isEscapeKeyExitEligible,
  requestFullscreenSafe,
  resolveExitImmersiveMode,
  shouldRequestBrowserFullscreen,
} from './displayModes.ts';

export interface CharacterPlaygroundProps {
  libraryRefreshSignal?: number;
  isActive?: boolean;
  onDisplayModeChange?: (mode: PlaygroundDisplayMode) => void;
}

function makeClientEvent(kind: PlaygroundEventKind, message: string) {
  return {
    eventId: `pevt-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
    kind,
    message: message.slice(0, 500),
  };
}

export function CharacterPlayground({
  libraryRefreshSignal = 0,
  isActive = true,
  onDisplayModeChange,
}: CharacterPlaygroundProps) {
  const [characters, setCharacters] = useState<PlaygroundCatalogCharacterEntry[]>([]);
  const [maps, setMaps] = useState<PlaygroundCatalogMapOption[]>([]);
  const [definitionsLookup, setDefinitionsLookup] = useState<MapDefinitionsLookup>({
    terrainSetsByRevisionId: {},
    objectsByRevisionId: {},
    structuresByRevisionId: {},
  });
  const [session, setSession] = useState<PlaygroundSessionRecord | null>(null);
  const [dependencyReport, setDependencyReport] =
    useState<PlaygroundDependencyCheckReport | null>(null);
  const [buffersBySha, setBuffersBySha] = useState<Record<string, PixelBuffer | undefined>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [depthDebug, setDepthDebug] = useState<PlaygroundDepthDebugSummary | null>(null);
  const [animElapsedMs, setAnimElapsedMs] = useState(0);
  const [displayMode, setDisplayModeState] = useState<PlaygroundDisplayMode>('standard');
  const [isInspectorOpen, setIsInspectorOpen] = useState(true);
  const [fullscreenFallbackActive, setFullscreenFallbackActive] = useState(false);
  const [disposablePreview, setDisposablePreview] =
    useState<DisposableDirectionalPreview | null>(null);
  const [qaModeActive, setQaModeActive] = useState(false);
  const [isQaCandidateSelected, setIsQaCandidateSelected] = useState(false);
  const savedAnchorBeforePreviewRef = useRef<{
    groundAnchorX: number;
    groundAnchorY: number;
    facingDirectionId: string;
  } | null>(null);

  const playgroundRootRef = useRef<HTMLDivElement | null>(null);
  const displayModeRef = useRef<PlaygroundDisplayMode>('standard');
  const preImmersiveModeRef = useRef<Exclude<PlaygroundDisplayMode, 'immersive'>>('standard');
  const enteredBrowserFullscreenRef = useRef(false);
  const onDisplayModeChangeRef = useRef(onDisplayModeChange);
  onDisplayModeChangeRef.current = onDisplayModeChange;
  displayModeRef.current = displayMode;

  const inputVectorRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const lastBlockedKeyRef = useRef<string | null>(null);
  const requestedBlobsRef = useRef<Set<string>>(new Set());

  const applyDisplayMode = useCallback(
    (nextMode: PlaygroundDisplayMode, options?: { syncFullscreen?: boolean }) => {
      const syncFullscreen = options?.syncFullscreen ?? true;
      const prevMode = displayModeRef.current;

      if (prevMode !== 'immersive' && nextMode === 'immersive') {
        preImmersiveModeRef.current = prevMode;
      }

      displayModeRef.current = nextMode;
      setDisplayModeState(nextMode);
      setIsInspectorOpen(getDefaultInspectorOpenForMode(nextMode));
      onDisplayModeChangeRef.current?.(nextMode);

      if (!syncFullscreen) {
        if (nextMode !== 'immersive') {
          enteredBrowserFullscreenRef.current = false;
          setFullscreenFallbackActive(false);
        }
        return;
      }

      if (shouldRequestBrowserFullscreen(prevMode, nextMode)) {
        setFullscreenFallbackActive(false);
        void requestFullscreenSafe(playgroundRootRef.current).then((entered) => {
          if (displayModeRef.current !== 'immersive') {
            if (entered) {
              void exitFullscreenSafe();
            }
            return;
          }
          enteredBrowserFullscreenRef.current = entered;
          setFullscreenFallbackActive(!entered);
        });
      } else if (prevMode === 'immersive' && nextMode !== 'immersive') {
        enteredBrowserFullscreenRef.current = false;
        setFullscreenFallbackActive(false);
        void exitFullscreenSafe();
      }
    },
    [],
  );

  const handleExitImmersive = useCallback(() => {
    const targetMode = resolveExitImmersiveMode(preImmersiveModeRef.current);
    applyDisplayMode(targetMode);
  }, [applyDisplayMode]);

  useEffect(() => {
    const onFullscreenChange = () => {
      const hasFullscreenElement =
        typeof document !== 'undefined' && Boolean(document.fullscreenElement);
      if (
        !hasFullscreenElement &&
        enteredBrowserFullscreenRef.current &&
        displayModeRef.current === 'immersive'
      ) {
        enteredBrowserFullscreenRef.current = false;
        setFullscreenFallbackActive(false);
        const targetMode = resolveExitImmersiveMode(preImmersiveModeRef.current);
        displayModeRef.current = targetMode;
        setDisplayModeState(targetMode);
        setIsInspectorOpen(getDefaultInspectorOpenForMode(targetMode));
        onDisplayModeChangeRef.current?.(targetMode);
      }
    };

    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (
        isEscapeKeyExitEligible({
          key: event.key,
          isPlaygroundActive: isActive,
          displayMode: displayModeRef.current,
          defaultPrevented: event.defaultPrevented,
        })
      ) {
        event.preventDefault();
        handleExitImmersive();
      }
    };

    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, [isActive, handleExitImmersive]);

  // If the user navigates away via browser history while immersive is active, exit immersive cleanly
  // so other workspaces always show header/nav and returning never auto-enters immersive mode.
  useEffect(() => {
    if (!isActive && displayModeRef.current === 'immersive') {
      const targetMode = resolveExitImmersiveMode(preImmersiveModeRef.current);
      applyDisplayMode(targetMode);
    }
  }, [isActive, applyDisplayMode]);

  const handleCenterCharacter = useCallback(() => {
    setSession((prev) =>
      prev
        ? {
            ...prev,
            camera: {
              ...prev.camera,
              mode: 'follow',
              freeCenterX: prev.movement.worldX,
              freeCenterY: prev.movement.worldY,
            },
          }
        : prev,
    );
  }, []);

  const handleToggleGrid = useCallback(() => {
    setSession((prev) => {
      if (!prev) return prev;
      const nextGrid = !(prev.debug.showDebugOverlay && prev.debug.showTileGrid);
      return {
        ...prev,
        debug: {
          ...prev.debug,
          showDebugOverlay: nextGrid ? true : prev.debug.showDebugOverlay,
          showTileGrid: nextGrid,
        },
      };
    });
  }, []);

  const handleToggleDepthOverlay = useCallback(() => {
    setSession((prev) =>
      prev
        ? {
            ...prev,
            debug: {
              ...prev.debug,
              showDebugOverlay: !prev.debug.showDebugOverlay,
            },
          }
        : prev,
    );
  }, []);

  const handleToggleInspector = useCallback(() => {
    setIsInspectorOpen((prev) => !prev);
  }, []);

  const fallbackBaseline = useMemo(
    () => buildSmallRiversideHomesteadBlueprint(),
    [],
  );

  const ensureBlobsLoaded = useCallback(async (shas: string[]) => {
    const missing = Array.from(new Set(shas)).filter(
      (sha) => sha && !isInMemoryPreviewBlobKey(sha) && !requestedBlobsRef.current.has(sha),
    );
    if (missing.length === 0) return;

    for (const sha of missing) {
      requestedBlobsRef.current.add(sha);
    }

    const next: Record<string, PixelBuffer> = {};
    for (const sha of missing) {
      try {
        const res = await fetch(`/api/library/blobs/${encodeURIComponent(sha)}`);
        if (!res.ok) continue;
        const blob = await res.blob();
        next[sha] = await decodePngBlobToPixelBuffer(blob);
      } catch {
        // Validation surfaces broken blobs cleanly
      }
    }
    if (Object.keys(next).length > 0) {
      setBuffersBySha((prev) => ({ ...prev, ...next }));
    }
  }, []);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const [catRes, sessRes] = await Promise.all([
        fetch('/api/playground/catalog'),
        fetch(
          `/api/playground/sessions?sessionId=${encodeURIComponent(DEFAULT_PLAYGROUND_SESSION_ID)}`,
        ),
      ]);
      const [catJson, sessJson] = await Promise.all([catRes.json(), sessRes.json()]);

      if (!catRes.ok || !catJson.ok) {
        setErrorMessage(
          catJson?.error?.message ?? 'Unable to load Character Playground catalog.',
        );
      } else {
        setCharacters(catJson.characters ?? []);
        setMaps(catJson.maps ?? []);
        setDefinitionsLookup(
          catJson.definitionsLookup ?? {
            terrainSetsByRevisionId: {},
            objectsByRevisionId: {},
            structuresByRevisionId: {},
          },
        );
      }

      if (!sessRes.ok || !sessJson.ok) {
        setErrorMessage(
          sessJson?.error?.message ?? 'Unable to load Character Playground session.',
        );
      } else {
        setSession(sessJson.session);
        setDependencyReport(sessJson.dependencyReport ?? null);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Network error loading Character Playground.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace, libraryRefreshSignal]);

  // Resolve pinned map revision (read-only consumer)
  const activeMapRevision: MapRevision = useMemo(() => {
    if (!session) return fallbackBaseline;
    const matchedMap = maps.find(
      (m) => m.mapId === session.mapPin.mapId && m.source === session.mapPin.source,
    );
    const matchedRev = matchedMap?.revisions.find(
      (r) => r.revisionId === session.mapPin.revisionId,
    );
    return matchedRev ?? fallbackBaseline;
  }, [session, maps, fallbackBaseline]);

  // Resolve selected character entry, exact version, directional set, and animations
  const selectedCharacterEntry = useMemo(() => {
    if (!session?.characterPin) return null;
    return (
      characters.find((c) => c.asset.assetId === session.characterPin?.assetId) ?? null
    );
  }, [session?.characterPin, characters]);

  const selectedCharacterVersion = useMemo(() => {
    if (!session?.characterPin || !selectedCharacterEntry) return null;
    return (
      selectedCharacterEntry.versions.find(
        (v) => v.versionId === session.characterPin?.versionId,
      ) ?? null
    );
  }, [session?.characterPin, selectedCharacterEntry]);

  const activeQaPreview =
    isQaCandidateSelected && disposablePreview ? disposablePreview : null;

  const disposableBuffers = useMemo(
    () => (activeQaPreview ? buildDisposableBuffersMap(activeQaPreview) : null),
    [activeQaPreview],
  );

  const canvasBuffersBySha = useMemo(
    () => (disposableBuffers ? { ...buffersBySha, ...disposableBuffers } : buffersBySha),
    [buffersBySha, disposableBuffers],
  );

  const activeCapabilityReport = useMemo(() => {
    if (activeQaPreview) {
      return buildDisposablePreviewCapabilityReport(activeQaPreview);
    }
    if (!selectedCharacterEntry || !selectedCharacterVersion || !session?.characterPin) {
      return null;
    }
    return inspectCharacterCapabilities({
      asset: selectedCharacterEntry.asset,
      version: selectedCharacterVersion,
      directionalSpriteSets: selectedCharacterEntry.linkedSpriteSets,
      animations: selectedCharacterEntry.linkedAnimations,
      selectedDirectionalSpriteSetId:
        session.characterPin.selectedDirectionalSpriteSetId,
    });
  }, [activeQaPreview, selectedCharacterEntry, selectedCharacterVersion, session?.characterPin]);

  const activeDirectionalSpriteSet = useMemo(() => {
    if (activeQaPreview) return null;
    if (!selectedCharacterEntry || !session?.characterPin?.selectedDirectionalSpriteSetId) {
      return null;
    }
    return (
      selectedCharacterEntry.linkedSpriteSets.find(
        (s) => s.spriteSetId === session.characterPin?.selectedDirectionalSpriteSetId,
      ) ?? null
    );
  }, [activeQaPreview, selectedCharacterEntry, session?.characterPin?.selectedDirectionalSpriteSetId]);

  const visualFrame = useMemo(() => {
    if (activeQaPreview && session) {
      return resolveDisposablePreviewVisualFrame({
        preview: activeQaPreview,
        facingDirectionId: session.movement.facingDirectionId,
        isMoving: session.movement.isMoving,
      });
    }
    if (!session?.characterPin) return null;
    return resolvePlaygroundCharacterFrame({
      staticSource: {
        sourceBlobSha256: session.characterPin.sourceBlobSha256,
        naturalDimensions: session.characterPin.naturalDimensions,
      },
      directionalSpriteSet: activeDirectionalSpriteSet,
      animations: selectedCharacterEntry?.linkedAnimations ?? [],
      selectedAnimationId: session.characterPin.selectedAnimationId,
      selectedAnimationRevisionId: session.characterPin.selectedAnimationRevisionId,
      selectedCategory: session.animationState.selectedCategory,
      facingDirectionId: session.movement.facingDirectionId,
      isMoving: session.movement.isMoving,
      isPlaying: session.animationState.isPlaying,
      elapsedMs: animElapsedMs,
      manualFrameIndex: session.animationState.manualFrameIndex,
      speedScale: session.animationState.speedScale,
    });
  }, [
    activeQaPreview,
    session?.characterPin,
    session?.animationState,
    session?.movement.facingDirectionId,
    session?.movement.isMoving,
    activeDirectionalSpriteSet,
    selectedCharacterEntry,
    animElapsedMs,
  ]);

  // Preload PNG blobs needed by character, animations, directional sets, and map Stage A bindings
  useEffect(() => {
    const shas: string[] = [];
    if (session?.characterPin?.sourceBlobSha256) {
      shas.push(session.characterPin.sourceBlobSha256);
    }
    if (visualFrame?.sourceBlobSha256) {
      shas.push(visualFrame.sourceBlobSha256);
    }
    for (const pin of activeMapRevision.dependencyPins) {
      for (const ref of pin.referencedAssets) {
        if (ref.sourceBlobSha256) shas.push(ref.sourceBlobSha256);
      }
    }
    if (shas.length > 0) {
      void ensureBlobsLoaded(shas);
    }
  }, [session?.characterPin, visualFrame?.sourceBlobSha256, activeMapRevision, ensureBlobsLoaded]);

  // Real-time deterministic movement & M4 animation loop
  useEffect(() => {
    if (!session) return;
    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      const dtMs = Math.min(80, Math.max(0, now - lastTime));
      lastTime = now;
      const vec = inputVectorRef.current;
      const isKeyHeld = vec.dx !== 0 || vec.dy !== 0;

      if (
        (session.animationState.isPlaying || (isKeyHeld && session.movement.testingEnabled && !session.movement.paused)) &&
        activeCapabilityReport?.supportsAnimationPlayback
      ) {
        setAnimElapsedMs((prev) => prev + dtMs);
      }

      if (isKeyHeld && session.movement.testingEnabled && !session.movement.paused) {
        setSession((prev) => {
          if (!prev) return prev;
          const stepRes = stepCharacterMovement({
            revision: activeMapRevision,
            lookup: definitionsLookup,
            movement: prev.movement,
            collision: prev.collision,
            inputVector: vec,
            deltaSeconds: dtMs / 1000,
            availableDirections: activeCapabilityReport?.availableDirections ?? [],
          });

          let nextLog = prev.eventLog;
          if (stepRes.blocked && stepRes.blockedReason) {
            if (lastBlockedKeyRef.current !== stepRes.blockedReason) {
              lastBlockedKeyRef.current = stepRes.blockedReason;
              nextLog = [
                makeClientEvent(
                  'movement_blocked',
                  `Movement blocked by ${stepRes.blockedReason}`,
                ),
                ...nextLog,
              ].slice(0, 200);
            }
          } else {
            lastBlockedKeyRef.current = null;
          }

          if (stepRes.elevationChanged) {
            nextLog = [
              makeClientEvent(
                'elevation_changed',
                `Elevation tier changed to Tier ${stepRes.movement.elevationTier} (${stepRes.evaluation.primaryEval.source}).`,
              ),
              ...nextLog,
            ].slice(0, 200);
          }

          if (stepRes.directionChanged) {
            nextLog = [
              makeClientEvent(
                'direction_changed',
                `Facing direction switched to ${stepRes.movement.facingDirectionId}.`,
              ),
              ...nextLog,
            ].slice(0, 200);
          }

          return {
            ...prev,
            movement: stepRes.movement,
            eventLog: nextLog,
          };
        });
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    Boolean(session),
    session?.animationState.isPlaying,
    session?.movement.testingEnabled,
    session?.movement.paused,
    activeMapRevision,
    definitionsLookup,
    activeCapabilityReport,
  ]);

  const pointEval = useMemo(() => {
    if (!session) {
      return {
        walkable: true,
        mode: 'walkable',
        source: 'default_ground',
        onRampId: null,
        activeElevationRegionId: null,
      };
    }
    const res = evaluateCharacterFootprint({
      revision: activeMapRevision,
      lookup: definitionsLookup,
      worldX: session.movement.worldX,
      worldY: session.movement.worldY,
      collision: session.collision,
    });
    return {
      walkable: res.walkable,
      mode: res.blockedMode ?? res.primaryEval.mode,
      source: res.blockedBySource ?? res.primaryEval.source,
      onRampId: res.onRampId,
      activeElevationRegionId: res.activeElevationRegionId,
    };
  }, [session, activeMapRevision, definitionsLookup]);

  const handleLoadDisposablePreview = useCallback((preview: DisposableDirectionalPreview) => {
    const avail = getDisposablePreviewAvailableDirections(preview);
    const defaultDir = avail[0] ?? 'S';
    setQaModeActive(true);
    setDisposablePreview(preview);
    setIsQaCandidateSelected(true);
    setAnimElapsedMs(0);
    setErrorMessage(null);
    setStatusMessage(
      `Loaded ${preview.label} strictly in memory (zero Library or blob-store writes). Explicit session anchor (${preview.groundAnchor.groundAnchorX}, ${preview.groundAnchor.groundAnchorY}) applied.`,
    );
    setSession((prev) => {
      if (!prev) return prev;
      if (!savedAnchorBeforePreviewRef.current) {
        savedAnchorBeforePreviewRef.current = {
          groundAnchorX: prev.collision.groundAnchorX,
          groundAnchorY: prev.collision.groundAnchorY,
          facingDirectionId: prev.movement.facingDirectionId,
        };
      }
      return {
        ...prev,
        movement: {
          ...prev.movement,
          facingDirectionId: defaultDir,
          isMoving: false,
        },
        collision: {
          ...prev.collision,
          groundAnchorX: preview.groundAnchor.groundAnchorX,
          groundAnchorY: preview.groundAnchor.groundAnchorY,
        },
        animationState: {
          ...prev.animationState,
          isPlaying: false,
          manualFrameIndex: 0,
        },
        eventLog: [
          makeClientEvent(
            'character_selected',
            `Loaded ephemeral in-memory QA preview "${preview.label}" (${avail.join(', ')}). Not persisted.`,
          ),
          ...prev.eventLog,
        ].slice(0, 200),
      };
    });
  }, []);

  const handleSelectQaCandidate = useCallback(() => {
    if (!disposablePreview) return;
    const avail = getDisposablePreviewAvailableDirections(disposablePreview);
    const defaultDir = avail[0] ?? 'S';
    setIsQaCandidateSelected(true);
    setAnimElapsedMs(0);
    setErrorMessage(null);
    setStatusMessage(
      `Selected ${CAELIA_64_QA_DISPLAY_NAME} (DISPOSABLE QA — NOT IN LIBRARY). Session anchor (${disposablePreview.groundAnchor.groundAnchorX}, ${disposablePreview.groundAnchor.groundAnchorY}) applied.`,
    );
    setSession((prev) => {
      if (!prev) return prev;
      if (!savedAnchorBeforePreviewRef.current) {
        savedAnchorBeforePreviewRef.current = {
          groundAnchorX: prev.collision.groundAnchorX,
          groundAnchorY: prev.collision.groundAnchorY,
          facingDirectionId: prev.movement.facingDirectionId,
        };
      }
      return {
        ...prev,
        movement: {
          ...prev.movement,
          facingDirectionId: defaultDir,
          isMoving: false,
        },
        collision: {
          ...prev.collision,
          groundAnchorX: disposablePreview.groundAnchor.groundAnchorX,
          groundAnchorY: disposablePreview.groundAnchor.groundAnchorY,
        },
        animationState: {
          ...prev.animationState,
          isPlaying: false,
          manualFrameIndex: 0,
        },
      };
    });
  }, [disposablePreview]);

  const handleReturnToLibrarySelection = useCallback(() => {
    const restore = savedAnchorBeforePreviewRef.current;
    savedAnchorBeforePreviewRef.current = null;
    setIsQaCandidateSelected(false);
    setAnimElapsedMs(0);
    setErrorMessage(null);
    setStatusMessage(
      'Returned to Library Character Selector. Production selection state preserved untouched.',
    );
    setSession((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        movement: {
          ...prev.movement,
          facingDirectionId: restore?.facingDirectionId ?? prev.movement.facingDirectionId,
          isMoving: false,
        },
        collision: restore
          ? {
              ...prev.collision,
              groundAnchorX: restore.groundAnchorX,
              groundAnchorY: restore.groundAnchorY,
            }
          : prev.collision,
      };
    });
  }, []);

  const handleDiscardDisposablePreview = useCallback(() => {
    const restore = savedAnchorBeforePreviewRef.current;
    savedAnchorBeforePreviewRef.current = null;
    setIsQaCandidateSelected(false);
    setDisposablePreview(null);
    setAnimElapsedMs(0);
    setErrorMessage(null);
    setStatusMessage(
      'Discarded in-memory QA preview and restored session anchor. Zero Library or blob-store records were written.',
    );
    setSession((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        movement: {
          ...prev.movement,
          facingDirectionId: restore?.facingDirectionId ?? prev.movement.facingDirectionId,
          isMoving: false,
        },
        collision: restore
          ? {
              ...prev.collision,
              groundAnchorX: restore.groundAnchorX,
              groundAnchorY: restore.groundAnchorY,
            }
          : prev.collision,
        eventLog: [
          makeClientEvent(
            'session_reset',
            'Discarded ephemeral in-memory QA preview and cleared temporary buffers.',
          ),
          ...prev.eventLog,
        ].slice(0, 200),
      };
    });
  }, []);

  const handleToggleQaMode = useCallback(
    (enabled: boolean) => {
      if (enabled) {
        setQaModeActive(true);
        setErrorMessage(null);
        setStatusMessage(
          'QA Mode enabled. Disposable QA selections stay strictly in memory and are excluded from Save Session.',
        );
      } else {
        setQaModeActive(false);
        if (disposablePreview || isQaCandidateSelected) {
          handleDiscardDisposablePreview();
        } else {
          setStatusMessage('QA Mode disabled. Normal Character Selector active.');
        }
      }
    },
    [disposablePreview, isQaCandidateSelected, handleDiscardDisposablePreview],
  );

  const persistSession = async (candidate: PlaygroundSessionRecord) => {
    const saveGuard = canSavePlaygroundSessionWithQaState({
      qaModeActive,
      isQaCandidateSelected,
      disposablePreview,
    });
    if (!saveGuard.allowed) {
      setErrorMessage(saveGuard.reason);
      return;
    }
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch(
        `/api/playground/sessions/${encodeURIComponent(candidate.sessionId)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(candidate),
        },
      );
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setErrorMessage(
          json?.error?.message ?? 'Failed to save Playground session.',
        );
        return;
      }
      setSession(json.session);
      setDependencyReport(json.dependencyReport ?? null);
      setStatusMessage('Playground session persisted independently.');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Network error saving session.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleResetSession = async () => {
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch(
        `/api/playground/sessions/${encodeURIComponent(
          session?.sessionId ?? DEFAULT_PLAYGROUND_SESSION_ID,
        )}/reset`,
        { method: 'POST' },
      );
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setErrorMessage(json?.error?.message ?? 'Unable to reset session.');
        return;
      }
      setIsQaCandidateSelected(false);
      setQaModeActive(false);
      setDisposablePreview(null);
      savedAnchorBeforePreviewRef.current = null;
      setSession(json.session);
      setDependencyReport(json.dependencyReport ?? null);
      setAnimElapsedMs(0);
      setStatusMessage('Playground session reset to defaults.');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Network error resetting session.',
      );
    } finally {
      setSaving(false);
    }
  };

  if (loading && !session) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#0d121c] p-8 text-sm text-slate-300">
        Loading Character Playground...
      </div>
    );
  }

  if (!session) {
    return (
      <div className="rounded-xl border border-rose-500/40 bg-rose-950/20 p-6 text-sm text-rose-200">
        {errorMessage ?? 'Unable to initialize Character Playground session.'}
      </div>
    );
  }

  const isImmersive = displayMode === 'immersive';
  const isExpanded = displayMode === 'expanded';
  const isStandard = displayMode === 'standard';

  const gridLayoutClass = isImmersive
    ? 'relative flex-1 min-h-0 min-w-0 flex flex-col'
    : isExpanded
      ? isInspectorOpen
        ? 'grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_330px] gap-4 items-start'
        : 'grid grid-cols-1 gap-4 items-start'
      : isInspectorOpen
        ? 'grid grid-cols-1 xl:grid-cols-[310px_minmax(0,1fr)_330px] gap-4 items-start'
        : 'grid grid-cols-1 xl:grid-cols-[310px_minmax(0,1fr)] gap-4 items-start';

  return (
    <div
      ref={playgroundRootRef}
      data-playground-display-mode={displayMode}
      className={
        isImmersive
          ? 'fixed inset-0 z-40 flex h-[100dvh] w-screen max-w-none flex-col overflow-hidden bg-[#070b12]'
          : isExpanded
            ? 'space-y-3'
            : 'space-y-4'
      }
    >
      {/* Dedicated Top Bar (hidden in Immersive mode) */}
      <div
        className={
          isImmersive
            ? 'hidden'
            : `flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 ${
                isExpanded ? 'pb-2.5' : 'pb-3.5'
              }`
        }
      >
        <div className={isExpanded ? 'space-y-0.5' : 'space-y-1'}>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span>Dedicated Test Bench</span>
            <span>·</span>
            <span className="font-mono text-slate-300">
              Map: {session.mapPin.title} (rev {session.mapPin.revisionNumber})
            </span>
          </div>
          <h1
            className={`font-semibold tracking-tight text-white ${
              isExpanded ? 'text-xl' : 'text-2xl'
            }`}
          >
            Character Playground
          </h1>
          {!isExpanded && (
            <p className="text-xs text-slate-300">
              Test Library characters in an interactive 2.5D environment using exact immutable
              versions, real M4 animations, and honest capability inspection.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Adaptive Display Mode Selector */}
          <div
            role="group"
            aria-label="Character Playground display mode"
            className="flex items-center rounded-lg border border-slate-700 bg-[#0d121c] p-0.5"
          >
            {PLAYGROUND_DISPLAY_MODES.map((mode) => {
              const active = displayMode === mode.id;
              const Icon =
                mode.id === 'standard'
                  ? Square
                  : mode.id === 'expanded'
                    ? Columns2
                    : Maximize2;
              return (
                <button
                  key={mode.id}
                  type="button"
                  aria-pressed={active}
                  title={mode.description}
                  onClick={() => applyDisplayMode(mode.id)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-indigo-400 ${
                    active
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden sm:inline">{mode.shortLabel}</span>
                  <span className="sr-only sm:hidden">{mode.label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => void loadWorkspace()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Reload Catalog</span>
          </button>

          <button
            type="button"
            onClick={() => void handleResetSession()}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset Defaults</span>
          </button>

          <button
            type="button"
            onClick={() => void persistSession(session)}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? 'Saving...' : 'Save Session'}</span>
          </button>
        </div>
      </div>

      {/* Banners (hidden in Immersive mode) */}
      {!isImmersive && errorMessage && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-4 py-2 text-xs text-rose-200"
        >
          {errorMessage}
        </div>
      )}

      {!isImmersive && dependencyReport && !dependencyReport.valid && (
        <div
          role="alert"
          className="rounded-lg border border-amber-500/40 bg-amber-950/30 px-4 py-2 text-xs text-amber-200"
        >
          Missing dependency detected: {dependencyReport.missingDependencies.join(' · ')}
        </div>
      )}

      {!isImmersive && statusMessage && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 px-4 py-2 text-xs text-emerald-200">
          {statusMessage}
        </div>
      )}

      {/* Independent 3-Column Test-Bench Layout (children remain mounted across mode changes) */}
      <div className={gridLayoutClass}>
        {/* Left Column: Library Character Selector + Capability Inspector */}
        <div className={isStandard ? 'space-y-4 min-w-0' : 'hidden'}>
          <CharacterSelectorPanel
            characters={characters}
            selectedPin={session.characterPin}
            onSelectCharacterVersion={({
              entry,
              versionId,
              directionalSpriteSetId,
              animationId,
            }) => {
              const targetVer = entry.versions.find((v) => v.versionId === versionId);
              if (!targetVer) return;
              const cap = inspectCharacterCapabilities({
                asset: entry.asset,
                version: targetVer,
                directionalSpriteSets: entry.linkedSpriteSets,
                animations: entry.linkedAnimations,
                selectedDirectionalSpriteSetId: directionalSpriteSetId,
              });
              const defaultDir = cap.availableDirections[0] ?? 'S';
              const defaultCat = cap.availableAnimations[0]?.category ?? 'idle';
              const nextPin = {
                assetId: entry.asset.assetId,
                versionId: targetVer.versionId,
                semver: targetVer.semver,
                assetKind: entry.asset.assetKind,
                slug: entry.asset.slug,
                displayName: entry.displayName,
                sourceBlobSha256: targetVer.versionRelationships.sourceBlobSha256,
                naturalDimensions: targetVer.metrics.originalSourceDimensions,
                selectedDirectionalSpriteSetId: directionalSpriteSetId,
                selectedDirectionalSpriteRevision:
                  entry.linkedSpriteSets.find(
                    (s) => s.spriteSetId === directionalSpriteSetId,
                  )?.currentRevision ?? null,
                selectedAnimationId: animationId,
                selectedAnimationRevisionId:
                  entry.linkedAnimations.find((a) => a.animationId === animationId)
                    ?.currentRevisionId ?? null,
              };

              setIsQaCandidateSelected(false);
              setDisposablePreview(null);
              savedAnchorBeforePreviewRef.current = null;
              setAnimElapsedMs(0);
              setSession((prev) =>
                prev
                  ? {
                      ...prev,
                      characterPin: nextPin,
                      movement: {
                        ...prev.movement,
                        facingDirectionId: defaultDir,
                      },
                      collision: {
                        ...prev.collision,
                        groundAnchorX: Math.round(
                          targetVer.metrics.originalSourceDimensions.width / 2,
                        ),
                        groundAnchorY: Math.max(
                          4,
                          targetVer.metrics.originalSourceDimensions.height - 2,
                        ),
                      },
                      animationState: {
                        ...prev.animationState,
                        selectedCategory: defaultCat,
                        isPlaying: false,
                        manualFrameIndex: 0,
                      },
                      eventLog: [
                        makeClientEvent(
                          'character_selected',
                          `Pinned "${entry.displayName}" v${targetVer.semver} (${cap.capabilityLabel}).`,
                        ),
                        ...prev.eventLog,
                      ].slice(0, 200),
                    }
                  : prev,
              );
            }}
            qaModeActive={qaModeActive}
            onToggleQaMode={handleToggleQaMode}
            qaCandidatePreview={disposablePreview}
            isQaCandidateSelected={isQaCandidateSelected}
            onSelectQaCandidate={handleSelectQaCandidate}
            onReturnToLibrarySelection={handleReturnToLibrarySelection}
          />

          <DisposablePreviewPanel
            activePreview={disposablePreview}
            onLoadPreview={handleLoadDisposablePreview}
            onDiscardPreview={handleDiscardDisposablePreview}
          />

          <CapabilityInspectorCard report={activeCapabilityReport} />
        </div>

        {/* Center Stage: Live Interactive 2.5D Playground Viewport */}
        <PlaygroundCanvas
          mapRevision={activeMapRevision}
          definitionsLookup={definitionsLookup}
          buffersBySha={canvasBuffersBySha}
          characterLabel={activeQaPreview?.label ?? session.characterPin?.displayName ?? null}
          visualFrame={visualFrame}
          movement={session.movement}
          collision={session.collision}
          camera={session.camera}
          debug={session.debug}
          onFreePanCamera={(cx, cy) =>
            setSession((prev) =>
              prev
                ? {
                    ...prev,
                    camera: { ...prev.camera, freeCenterX: cx, freeCenterY: cy },
                  }
                : prev,
            )
          }
          onZoomChange={(zoom) =>
            setSession((prev) =>
              prev ? { ...prev, camera: { ...prev.camera, zoom } } : prev,
            )
          }
          onCameraModeChange={(mode) =>
            setSession((prev) =>
              prev
                ? {
                    ...prev,
                    camera: {
                      ...prev.camera,
                      mode,
                      freeCenterX:
                        mode === 'free'
                          ? prev.movement.worldX
                          : prev.camera.freeCenterX,
                      freeCenterY:
                        mode === 'free'
                          ? prev.movement.worldY
                          : prev.camera.freeCenterY,
                    },
                  }
                : prev,
            )
          }
          onResetCamera={() =>
            setSession((prev) =>
              prev
                ? {
                    ...prev,
                    camera: {
                      ...prev.camera,
                      mode: 'follow',
                      zoom: 1.5,
                      freeCenterX: prev.movement.worldX,
                      freeCenterY: prev.movement.worldY,
                    },
                  }
                : prev,
            )
          }
          onToggleTesting={() =>
            setSession((prev) =>
              prev
                ? {
                    ...prev,
                    movement: {
                      ...prev.movement,
                      testingEnabled: !prev.movement.testingEnabled,
                      isMoving: false,
                    },
                  }
                : prev,
            )
          }
          onTogglePause={() =>
            setSession((prev) =>
              prev
                ? {
                    ...prev,
                    movement: {
                      ...prev.movement,
                      paused: !prev.movement.paused,
                      isMoving: false,
                    },
                  }
                : prev,
            )
          }
          onResetToSpawn={() => {
            const sp = activeMapRevision.spawnPoints[0] ?? {
              worldX: 304,
              worldY: 368,
              elevationTier: 0,
            };
            setSession((prev) =>
              prev
                ? {
                    ...prev,
                    movement: {
                      ...prev.movement,
                      worldX: sp.worldX,
                      worldY: sp.worldY,
                      elevationTier: sp.elevationTier,
                      elevationPx: sp.elevationTier * 16,
                      isMoving: false,
                    },
                  }
                : prev,
            );
          }}
          onKeyVectorChange={(dx, dy) => {
            inputVectorRef.current = { dx, dy };
            if (dx === 0 && dy === 0) {
              setSession((prev) =>
                prev && prev.movement.isMoving
                  ? { ...prev, movement: { ...prev.movement, isMoving: false } }
                  : prev,
              );
            }
          }}
          onStepNudge={(dx, dy) => {
            setSession((prev) => {
              if (!prev) return prev;
              const stepRes = stepCharacterMovement({
                revision: activeMapRevision,
                lookup: definitionsLookup,
                movement: prev.movement,
                collision: prev.collision,
                inputVector: { dx, dy },
                deltaSeconds: 0.1,
                availableDirections: activeCapabilityReport?.availableDirections ?? [],
              });
              let nextLog = prev.eventLog;
              if (stepRes.blocked && stepRes.blockedReason) {
                nextLog = [
                  makeClientEvent(
                    'movement_blocked',
                    `Movement blocked by ${stepRes.blockedReason}`,
                  ),
                  ...nextLog,
                ].slice(0, 200);
              }
              return {
                ...prev,
                movement: { ...stepRes.movement, isMoving: false },
                eventLog: nextLog,
              };
            });
          }}
          onDepthDebugChange={setDepthDebug}
          displayMode={displayMode}
          isInspectorOpen={isInspectorOpen}
          fullscreenFallbackActive={fullscreenFallbackActive}
          onDisplayModeChange={applyDisplayMode}
          onExitImmersive={handleExitImmersive}
          onCenterCharacter={handleCenterCharacter}
          onToggleGrid={handleToggleGrid}
          onToggleDepthOverlay={handleToggleDepthOverlay}
          onToggleInspector={handleToggleInspector}
        />

        {/* Right Column: Inspector Controls, Animation Playback, Camera, Debug & Event Log */}
        <div
          className={
            !isInspectorOpen
              ? 'hidden'
              : isImmersive
                ? 'fixed top-16 right-2 bottom-16 sm:top-[68px] sm:right-3 sm:bottom-[68px] z-30 w-[min(340px,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] flex flex-col'
                : 'min-w-0'
          }
        >
          <PlaygroundControlsPanels
            compactOverlay={isImmersive}
            maps={maps}
            mapPin={session.mapPin}
          onSelectMapRevision={(opt, revisionId) => {
            const targetRev =
              opt.revisions.find((r) => r.revisionId === revisionId) ??
              opt.revisions[opt.revisions.length - 1];
            if (!targetRev) return;
            const spawn = targetRev.spawnPoints[0] ?? {
              worldX: 304,
              worldY: 368,
              elevationTier: 0,
            };
            setSession((prev) =>
              prev
                ? {
                    ...prev,
                    mapPin: {
                      source: opt.source,
                      mapId: opt.mapId,
                      revisionId: targetRev.revisionId,
                      revisionNumber: targetRev.revisionNumber,
                      title: opt.title,
                    },
                    movement: {
                      ...prev.movement,
                      worldX: spawn.worldX,
                      worldY: spawn.worldY,
                      elevationTier: spawn.elevationTier,
                      elevationPx: spawn.elevationTier * 16,
                    },
                    eventLog: [
                      makeClientEvent(
                        'map_revision_selected',
                        `Loaded read-only map "${opt.title}" (rev ${targetRev.revisionNumber}).`,
                      ),
                      ...prev.eventLog,
                    ].slice(0, 200),
                  }
                : prev,
            );
          }}
          capability={activeCapabilityReport}
          movement={session.movement}
          collision={session.collision}
          camera={session.camera}
          animationState={session.animationState}
          debug={session.debug}
          visualFrame={visualFrame}
          pointEvalSummary={pointEval}
          depthDebug={depthDebug}
          eventLog={session.eventLog}
          onMovementChange={(patch) =>
            setSession((prev) =>
              prev ? { ...prev, movement: { ...prev.movement, ...patch } } : prev,
            )
          }
          onCollisionChange={(patch) =>
            setSession((prev) => {
              if (!prev) return prev;
              const logChanged =
                patch.collisionEnabled !== undefined &&
                patch.collisionEnabled !== prev.collision.collisionEnabled;
              return {
                ...prev,
                collision: { ...prev.collision, ...patch },
                eventLog: logChanged
                  ? [
                      makeClientEvent(
                        'collision_mode_changed',
                        patch.collisionEnabled
                          ? 'Collision enforcement enabled.'
                          : 'Collision disabled (diagnostic pass-through mode).',
                      ),
                      ...prev.eventLog,
                    ].slice(0, 200)
                  : prev.eventLog,
              };
            })
          }
          onCameraChange={(patch) =>
            setSession((prev) =>
              prev ? { ...prev, camera: { ...prev.camera, ...patch } } : prev,
            )
          }
          onResetCamera={() =>
            setSession((prev) =>
              prev
                ? {
                    ...prev,
                    camera: {
                      ...prev.camera,
                      mode: 'follow',
                      zoom: 1.5,
                      freeCenterX: prev.movement.worldX,
                      freeCenterY: prev.movement.worldY,
                    },
                  }
                : prev,
            )
          }
          onAnimationChange={(patch) =>
            setSession((prev) => {
              if (!prev) return prev;
              let nextLog = prev.eventLog;
              if (
                patch.isPlaying !== undefined &&
                patch.isPlaying !== prev.animationState.isPlaying
              ) {
                nextLog = [
                  makeClientEvent(
                    patch.isPlaying ? 'animation_started' : 'animation_stopped',
                    patch.isPlaying
                      ? `Started M4 animation playback (${prev.animationState.selectedCategory}).`
                      : 'Paused M4 animation playback.',
                  ),
                  ...nextLog,
                ].slice(0, 200);
              }
              return {
                ...prev,
                animationState: { ...prev.animationState, ...patch },
                eventLog: nextLog,
              };
            })
          }
          onStepAnimationFrame={(delta) => {
            const count = visualFrame?.frameCount ?? 0;
            if (count <= 0) return;
            setSession((prev) =>
              prev
                ? {
                    ...prev,
                    animationState: {
                      ...prev.animationState,
                      isPlaying: false,
                      manualFrameIndex:
                        (((prev.animationState.manualFrameIndex + delta) % count) + count) %
                        count,
                    },
                  }
                : prev,
            );
          }}
          onSelectDirection={(dirId) =>
            setSession((prev) =>
              prev
                ? {
                    ...prev,
                    movement: { ...prev.movement, facingDirectionId: dirId },
                    eventLog: [
                      makeClientEvent(
                        'direction_changed',
                        `Manually switched facing direction to ${dirId}.`,
                      ),
                      ...prev.eventLog,
                    ].slice(0, 200),
                  }
                : prev,
            )
          }
          onDebugChange={(patch) =>
            setSession((prev) =>
              prev ? { ...prev, debug: { ...prev.debug, ...patch } } : prev,
            )
          }
          onClearEventLog={() =>
            setSession((prev) => (prev ? { ...prev, eventLog: [] } : prev))
          }
          />
        </div>
      </div>
    </div>
  );
}
