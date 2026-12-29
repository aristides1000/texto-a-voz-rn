import * as Speech from 'expo-speech';
import type { MutableRefObject } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import {
  extractWordSpansForChunk,
  getSpanWeightMsAt1x,
  getStartIndexFromCursor,
  splitTextIntoIndexedChunks,
} from '../utils/chunking';
import { prepareTextForSpeech } from '../utils/textUtils';
import type { ChunkItem, SpeechVoiceOption, TextRange, WordSpan } from '../types/app';

interface UseSpeechEngineOptions {
  textRef: MutableRefObject<string>;
  chunkMaxChars: number;
  rate: number;
  voiceName: string;
  onSaveState?: () => void;
  onSetVoiceName?: (voiceIdentifier: string) => void;
  onHighlightChange?: (chunk: TextRange | null, word: TextRange | null) => void;
  onChunkCompleted?: (chunk: ChunkItem, index: number, total: number) => void;
  onChunkCompleteAll?: (totalChunks: number) => void;
}

function getNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

export function useSpeechEngine({
  textRef,
  chunkMaxChars,
  rate,
  voiceName,
  onSaveState,
  onSetVoiceName,
  onHighlightChange,
  onChunkCompleted,
  onChunkCompleteAll,
}: UseSpeechEngineOptions) {
  const [voices, setVoices] = useState<SpeechVoiceOption[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const [chunkIndicator, setChunkIndicator] = useState('Sin cola activa');

  const voicesRef = useRef<SpeechVoiceOption[]>([]);
  const chunksRef = useRef<ChunkItem[]>([]);
  const currentChunkIndexRef = useRef(0);
  const isPlayingRef = useRef(false);
  const isPausedRef = useRef(false);
  const speechSessionIdRef = useRef(0);
  const rateRef = useRef(rate);
  const voiceNameRef = useRef(voiceName);
  const chunkMaxCharsRef = useRef(chunkMaxChars);
  const usesManualPauseFallback = Platform.OS === 'android';
  const pausedByFallbackRef = useRef(false);

  const pendingCursorPosRef = useRef(0);
  const lastReadOffsetRef = useRef(0);
  const hasValidCursorRef = useRef(false);

  const activeWordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncSpansRef = useRef<WordSpan[]>([]);
  const syncSpanWeightsRef = useRef<number[]>([]);
  const syncTotalWeightRef = useRef(1);
  const syncEffectiveUnitsRef = useRef(0);
  const syncLastTickRef = useRef<number | null>(null);
  const syncCurrentSpanIdxRef = useRef(0);
  const speakChunkAtIndexRef = useRef<((idx: number, sessionId: number) => void) | null>(null);

  // Refs para callbacks recientes y evitar cierres obsoletos en onDone/onBoundary
  const callbacksRef = useRef({
    onSaveState,
    onSetVoiceName,
    onHighlightChange,
    onChunkCompleted,
    onChunkCompleteAll,
  });
  useEffect(() => {
    callbacksRef.current = {
      onSaveState,
      onSetVoiceName,
      onHighlightChange,
      onChunkCompleted,
      onChunkCompleteAll,
    };
  }, [onSaveState, onSetVoiceName, onHighlightChange, onChunkCompleted, onChunkCompleteAll]);

  useEffect(() => {
    rateRef.current = rate;
  }, [rate]);
  useEffect(() => {
    voiceNameRef.current = voiceName;
  }, [voiceName]);
  useEffect(() => {
    chunkMaxCharsRef.current = chunkMaxChars;
  }, [chunkMaxChars]);

  const clearWordTimer = useCallback(() => {
    if (activeWordTimerRef.current !== null) {
      clearTimeout(activeWordTimerRef.current);
      activeWordTimerRef.current = null;
    }
    syncLastTickRef.current = null;
  }, []);

  const clearHighlight = useCallback(() => {
    clearWordTimer();
    syncSpansRef.current = [];
    syncSpanWeightsRef.current = [];
    syncTotalWeightRef.current = 1;
    syncEffectiveUnitsRef.current = 0;
    syncCurrentSpanIdxRef.current = 0;
    callbacksRef.current.onHighlightChange?.(null, null);
  }, [clearWordTimer]);

  const populateVoices = useCallback(async () => {
    try {
      const allVoices = (await Speech.getAvailableVoicesAsync()) as SpeechVoiceOption[];
      if (!Array.isArray(allVoices) || !allVoices.length) return;

      const esEnVoices = allVoices.filter((v) => {
        const lang = (v.language || '').toLowerCase();
        return lang.startsWith('es') || lang.startsWith('en');
      });

      const candidates = esEnVoices.length ? esEnVoices : allVoices;
      const seen = new Set<string>();
      const deduped = candidates.filter((v) => {
        const key = `${v.identifier || v.name}__${v.language}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      deduped.sort((a, b) => {
        const aEs = (a.language || '').toLowerCase().startsWith('es');
        const bEs = (b.language || '').toLowerCase().startsWith('es');
        if (aEs && !bEs) return -1;
        if (!aEs && bEs) return 1;
        return (a.name || a.identifier || '').localeCompare(b.name || b.identifier || '', 'es');
      });

      voicesRef.current = deduped;
      setVoices(deduped);

      const desired = voiceNameRef.current;
      if (desired && deduped.some((v) => v.identifier === desired || v.name === desired)) {
        return;
      }

      const firstSpanish = deduped.find((v) => (v.language || '').toLowerCase().startsWith('es'));
      const chosen = firstSpanish
        ? firstSpanish.identifier
        : deduped[0]?.identifier || '';
      if (chosen) {
        voiceNameRef.current = chosen;
        callbacksRef.current.onSetVoiceName?.(chosen);
      }
    } catch {
      // Silencioso en plataformas donde getAvailableVoicesAsync falle temporalmente
    }
  }, []);

  useEffect(() => {
    const timers = [0, 400, 1500].map((delay) =>
      setTimeout(() => {
        if (!voicesRef.current.length) populateVoices();
      }, delay)
    );
    return () => {
      timers.forEach(clearTimeout);
    };
  }, [populateVoices]);

  const getCumulativeMsBefore = (idx: number) => {
    let sum = 0;
    const limit = Math.min(idx, syncSpanWeightsRef.current.length);
    for (let i = 0; i < limit; i++) sum += syncSpanWeightsRef.current[i];
    return sum;
  };

  const findSpanAtEffectiveMs = (targetMs: number) => {
    let cumulative = 0;
    const spans = syncSpansRef.current;
    const weights = syncSpanWeightsRef.current;
    for (let i = 0; i < spans.length; i++) {
      const nextCum = cumulative + weights[i];
      if (targetMs < nextCum || i === spans.length - 1) {
        return { index: i, spanEndEffectiveMs: nextCum };
      }
      cumulative = nextCum;
    }
    return {
      index: Math.max(0, spans.length - 1),
      spanEndEffectiveMs: syncTotalWeightRef.current,
    };
  };

  const startWordSyncLoop = useCallback(
    (chunkObj: ChunkItem, sessionId: number, initialSpanIndex = 0) => {
      clearWordTimer();
      const spans = extractWordSpansForChunk(textRef.current, chunkObj) as WordSpan[];
      syncSpansRef.current = spans;
      if (!spans.length) return;

      const weights = spans.map((span) => getSpanWeightMsAt1x(span) as number);
      syncSpanWeightsRef.current = weights;
      syncTotalWeightRef.current = Math.max(
        1,
        weights.reduce((acc, w) => acc + w, 0)
      );

      const safeIdx = Math.max(0, Math.min(spans.length - 1, initialSpanIndex));
      syncCurrentSpanIdxRef.current = safeIdx;
      syncEffectiveUnitsRef.current = getCumulativeMsBefore(safeIdx);
      syncLastTickRef.current = getNowMs();

      const tick = () => {
        if (sessionId !== speechSessionIdRef.current || !isPlayingRef.current) return;
        const now = getNowMs();

        if (isPausedRef.current) {
          syncLastTickRef.current = now;
          activeWordTimerRef.current = setTimeout(tick, 100);
          return;
        }

        const currentRate = rateRef.current;
        if (syncLastTickRef.current !== null) {
          syncEffectiveUnitsRef.current += Math.max(0, now - syncLastTickRef.current) * currentRate;
        }
        syncLastTickRef.current = now;

        const { index, spanEndEffectiveMs } = findSpanAtEffectiveMs(syncEffectiveUnitsRef.current);
        syncCurrentSpanIdxRef.current = index;
        const activeSpan = syncSpansRef.current[index];
        if (activeSpan) {
          lastReadOffsetRef.current = activeSpan.start;
          pendingCursorPosRef.current = activeSpan.start;
          callbacksRef.current.onHighlightChange?.(
            { start: chunkObj.start, end: chunkObj.end },
            { start: activeSpan.start, end: activeSpan.end }
          );
        }

        const remainingEffective = Math.max(20, spanEndEffectiveMs - syncEffectiveUnitsRef.current);
        const remainingReal = Math.max(
          30,
          Math.min(180, Math.round(remainingEffective / Math.max(0.5, currentRate)))
        );

        if (
          index < syncSpansRef.current.length - 1 ||
          syncEffectiveUnitsRef.current < syncTotalWeightRef.current
        ) {
          activeWordTimerRef.current = setTimeout(tick, remainingReal);
        }
      };

      tick();
    },
    [clearWordTimer, textRef]
  );

  // Al detener, se conserva la posición, el porcentaje y el resaltado (comportamiento commit 2cc56c1).
  const stopSpeech = useCallback(
    (preserveLabel = true) => {
      speechSessionIdRef.current += 1;
      pausedByFallbackRef.current = false;
      clearWordTimer();
      Speech.stop();
      isPlayingRef.current = false;
      isPausedRef.current = false;
      setIsPlaying(false);
      setIsPaused(false);
      callbacksRef.current.onSaveState?.();

      if (preserveLabel) {
        setChunkIndicator((prev) =>
          prev && prev !== 'Sin cola activa' ? prev.replace(/^Detenido en:\s*/i, '') : 'Pausado'
        );
      }
    },
    [clearWordTimer]
  );

  const speakChunkAtIndex = useCallback(
    (idx: number, sessionId: number) => {
      if (sessionId !== speechSessionIdRef.current || !isPlayingRef.current) return;

      const chunks = chunksRef.current;
      if (idx >= chunks.length) {
        isPlayingRef.current = false;
        isPausedRef.current = false;
        pausedByFallbackRef.current = false;
        setIsPlaying(false);
        setIsPaused(false);
        lastReadOffsetRef.current = 0;
        pendingCursorPosRef.current = 0;
        hasValidCursorRef.current = false;
        callbacksRef.current.onSaveState?.();
        setProgress(100);
        clearHighlight();
        callbacksRef.current.onChunkCompleteAll?.(chunks.length);
        return;
      }

      const chunkObj = chunks[idx];
      const spokenText = prepareTextForSpeech(chunkObj.text) as string;

      if (!spokenText) {
        callbacksRef.current.onChunkCompleted?.(chunkObj, idx, chunks.length);
        speakChunkAtIndexRef.current?.(idx + 1, sessionId);
        return;
      }

      const selectedVoice = voicesRef.current.find(
        (v) => v.identifier === voiceNameRef.current || v.name === voiceNameRef.current
      );

      const handleStart = () => {
        if (sessionId !== speechSessionIdRef.current) return;
        currentChunkIndexRef.current = idx;
        lastReadOffsetRef.current = chunkObj.start;
        pendingCursorPosRef.current = chunkObj.start;
        hasValidCursorRef.current = true;
        callbacksRef.current.onSaveState?.();

        const spans = extractWordSpansForChunk(textRef.current, chunkObj) as WordSpan[];
        const initialSpan = spans[0] || null;
        callbacksRef.current.onHighlightChange?.(
          { start: chunkObj.start, end: chunkObj.end },
          initialSpan ? { start: initialSpan.start, end: initialSpan.end } : null
        );
        startWordSyncLoop(chunkObj, sessionId, 0);

        setProgress(Math.round(((idx + 1) / chunks.length) * 100));
        setChunkIndicator(`Bloque ${idx + 1} de ${chunks.length}`);
      };

      const handleBoundary = (event: { charIndex?: number; charLength?: number }) => {
        if (sessionId !== speechSessionIdRef.current || !isPlayingRef.current || isPausedRef.current) {
          return;
        }
        const charIdx = typeof event?.charIndex === 'number' ? event.charIndex : 0;
        const charLen = typeof event?.charLength === 'number' && event.charLength > 0 ? event.charLength : 0;
        const approxOffset = chunkObj.start + charIdx;
        const spans = syncSpansRef.current.length
          ? syncSpansRef.current
          : (extractWordSpansForChunk(textRef.current, chunkObj) as WordSpan[]);

        let matchedIdx = spans.findIndex((s) => approxOffset >= s.start && approxOffset <= s.end + 1);
        if (matchedIdx < 0 && spans.length) {
          let bestDist = Infinity;
          spans.forEach((s, i) => {
            const dist = Math.abs(s.start - approxOffset);
            if (dist < bestDist) {
              bestDist = dist;
              matchedIdx = i;
            }
          });
        }

        if (matchedIdx >= 0 && spans[matchedIdx]) {
          const matchedSpan = spans[matchedIdx];
          lastReadOffsetRef.current = matchedSpan.start;
          pendingCursorPosRef.current = matchedSpan.start;
          callbacksRef.current.onHighlightChange?.(
            { start: chunkObj.start, end: chunkObj.end },
            { start: matchedSpan.start, end: matchedSpan.end }
          );
          syncCurrentSpanIdxRef.current = matchedIdx;
          syncEffectiveUnitsRef.current = getCumulativeMsBefore(matchedIdx);
          syncLastTickRef.current = getNowMs();
        } else if (charLen > 0) {
          callbacksRef.current.onHighlightChange?.(
            { start: chunkObj.start, end: chunkObj.end },
            { start: approxOffset, end: approxOffset + charLen }
          );
        }
      };

      const handleDone = () => {
        if (sessionId !== speechSessionIdRef.current || isPausedRef.current) return;
        clearWordTimer();
        callbacksRef.current.onChunkCompleted?.(chunkObj, idx, chunks.length);
        speakChunkAtIndexRef.current?.(idx + 1, sessionId);
      };

      const handleError = () => {
        if (sessionId !== speechSessionIdRef.current || isPausedRef.current) return;
        stopSpeech(true);
      };

      const speechOptions: Speech.SpeechOptions = {
        language: selectedVoice?.language || 'es-ES',
        rate: rateRef.current,
        pitch: 1.0,
        voice: selectedVoice?.identifier,
        onStart: handleStart,
        onDone: handleDone,
        onStopped: () => {
          // Conserva resaltado y progreso al pausar o detener manualmente
        },
        onError: handleError,
      };

      // onBoundary está disponible en plataformas nativas compatibles
      (speechOptions as Speech.SpeechOptions & {
        onBoundary?: (event: { charIndex?: number; charLength?: number }) => void;
      }).onBoundary = handleBoundary;

      try {
        Speech.speak(spokenText, speechOptions);
      } catch {
        stopSpeech(true);
      }
    },
    [clearHighlight, clearWordTimer, startWordSyncLoop, stopSpeech, textRef]
  );

  useEffect(() => {
    speakChunkAtIndexRef.current = speakChunkAtIndex;
  }, [speakChunkAtIndex]);

  const startSpeech = useCallback(
    (
      fromChunkIndex: number | null = null,
      overrideText: string | null = null,
      overrideCursor: number | null = null
    ) => {
      const rawText = overrideText !== null ? overrideText : textRef.current;
      if (!rawText?.trim()) return false;

      if (!voicesRef.current.length) {
        void populateVoices();
      }

      speechSessionIdRef.current += 1;
      const currentSession = speechSessionIdRef.current;
      pausedByFallbackRef.current = false;
      clearWordTimer();
      Speech.stop();

      if (fromChunkIndex === null) {
        const candidate =
          overrideCursor !== null
            ? overrideCursor
            : pendingCursorPosRef.current > 0
              ? pendingCursorPosRef.current
              : lastReadOffsetRef.current;
        const startOffset = getStartIndexFromCursor(
          rawText,
          candidate,
          hasValidCursorRef.current || candidate > 0
        ) as number;
        lastReadOffsetRef.current = startOffset;
        pendingCursorPosRef.current = startOffset;
        hasValidCursorRef.current = true;
        callbacksRef.current.onSaveState?.();

        chunksRef.current = splitTextIntoIndexedChunks(
          rawText,
          startOffset,
          chunkMaxCharsRef.current
        ) as ChunkItem[];
        currentChunkIndexRef.current = 0;
      } else {
        currentChunkIndexRef.current = Math.max(0, fromChunkIndex);
      }

      if (!chunksRef.current.length) return false;

      isPlayingRef.current = true;
      isPausedRef.current = false;
      setIsPlaying(true);
      setIsPaused(false);
      speakChunkAtIndex(currentChunkIndexRef.current, currentSession);
      return true;
    },
    [clearWordTimer, populateVoices, speakChunkAtIndex, textRef]
  );

  const togglePause = useCallback(() => {
    if (!isPlayingRef.current) return;

    if (!isPausedRef.current) {
      if (syncLastTickRef.current !== null) {
        syncEffectiveUnitsRef.current +=
          Math.max(0, getNowMs() - syncLastTickRef.current) * rateRef.current;
      }
      syncLastTickRef.current = null;
      isPausedRef.current = true;
      setIsPaused(true);
      callbacksRef.current.onSaveState?.();

      if (usesManualPauseFallback) {
        // Android no soporta pause/resume nativo en expo-speech: detenemos preservando posición y resaltado
        speechSessionIdRef.current += 1;
        pausedByFallbackRef.current = true;
        clearWordTimer();
        Speech.stop();
      } else {
        Speech.pause();
      }
    } else {
      isPausedRef.current = false;
      setIsPaused(false);
      if (usesManualPauseFallback && pausedByFallbackRef.current) {
        pausedByFallbackRef.current = false;
        const resumeAt =
          pendingCursorPosRef.current > 0 ? pendingCursorPosRef.current : lastReadOffsetRef.current;
        startSpeech(null, textRef.current, resumeAt);
      } else {
        syncLastTickRef.current = getNowMs();
        Speech.resume();
      }
    }
  }, [clearWordTimer, startSpeech, textRef, usesManualPauseFallback]);

  const rebuildActiveQueue = useCallback(
    (newMaxChars: number) => {
      if (!isPlayingRef.current || isPausedRef.current || !textRef.current?.trim()) return;
      const currentOffset =
        chunksRef.current[currentChunkIndexRef.current]?.start ?? lastReadOffsetRef.current;
      lastReadOffsetRef.current = currentOffset;
      pendingCursorPosRef.current = currentOffset;
      chunksRef.current = splitTextIntoIndexedChunks(
        textRef.current,
        currentOffset,
        newMaxChars
      ) as ChunkItem[];
      currentChunkIndexRef.current = 0;
      speechSessionIdRef.current += 1;
      clearWordTimer();
      Speech.stop();
      speakChunkAtIndex(0, speechSessionIdRef.current);
    },
    [clearWordTimer, speakChunkAtIndex, textRef]
  );

  const restartCurrentChunk = useCallback(() => {
    if (!isPlayingRef.current || isPausedRef.current) return;
    const currentSpan = syncSpansRef.current[syncCurrentSpanIdxRef.current];
    if (currentSpan) {
      lastReadOffsetRef.current = currentSpan.start;
      pendingCursorPosRef.current = currentSpan.start;
    }
    const resumeAt =
      pendingCursorPosRef.current > 0 ? pendingCursorPosRef.current : lastReadOffsetRef.current;
    startSpeech(null, textRef.current, resumeAt);
  }, [startSpeech, textRef]);

  useEffect(() => {
    return () => {
      speechSessionIdRef.current += 1;
      clearWordTimer();
      Speech.stop();
    };
  }, [clearWordTimer]);

  return {
    voices,
    populateVoices,
    isPlaying,
    isPaused,
    progress,
    chunkIndicator,
    setChunkIndicator,
    startSpeech,
    togglePause,
    stopSpeech,
    clearHighlight,
    rebuildActiveQueue,
    restartCurrentChunk,
    pendingCursorPosRef,
    lastReadOffsetRef,
    hasValidCursorRef,
    isPlayingRef,
    isPausedRef,
  };
}
