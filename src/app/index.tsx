import * as Clipboard from 'expo-clipboard';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { VoicePickerModal } from '@/components/VoicePickerModal';
import {
  DEFAULT_CHUNK_CHARS,
  DEFAULT_FONT_SIZE,
  MAX_CHUNK_CHARS,
  MAX_FONT_SIZE,
  MIN_CHUNK_CHARS,
  MIN_FONT_SIZE,
  STORAGE_KEY,
} from '@/config/constants';
import { Palette } from '@/constants/theme';
import { useReaderContext } from '@/context/ReaderContext';
import { useSpeechEngine } from '@/hooks/useSpeechEngine';
import { fetchBookTextByUrl } from '@/services/txtRepoService';
import type {
  ActiveBookMeta,
  BookItem,
  ChunkItem,
  SavedReaderState,
  TextRange,
} from '@/types/app';
import { getStartIndexFromCursor, splitTextIntoIndexedChunks } from '@/utils/chunking';
import {
  computeProgressMetrics,
  formatCompletionLabel,
  getBookProgressKey,
  getSegmentIndexForOffset,
  getSegmentsForRange,
  getTotalSegmentsForLength,
  hydrateBookProgress,
  loadAllBookProgress,
  readStorageItem,
  saveBookProgressEntry,
  writeStorageItem,
} from '@/utils/progressUtils';
import { cleanTextForTTS } from '@/utils/textUtils';

function clampRate(value: number): number {
  return Math.min(2.5, Math.max(0.5, Number(value.toFixed(1))));
}

function clampFontSize(value: number): number {
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(value)));
}

export default function ReaderScreen() {
  const { pendingBookRequest, clearPendingBookRequest, bumpProgressVersion } = useReaderContext();

  const [isHydrated, setIsHydrated] = useState(false);
  const [activeBook, setActiveBook] = useState<ActiveBookMeta | null>(null);
  const [text, setText] = useState('');
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE);
  const [rate, setRate] = useState(1.0);
  const [chunkMaxChars, setChunkMaxChars] = useState(DEFAULT_CHUNK_CHARS);
  const [voiceName, setVoiceName] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [isEditing, setIsEditing] = useState(false);
  const [isDownloadingTxt, setIsDownloadingTxt] = useState(false);
  const [isVoiceModalOpen, setIsVoiceModalOpen] = useState(false);
  const [highlightChunk, setHighlightChunk] = useState<TextRange | null>(null);
  const [highlightWord, setHighlightWord] = useState<TextRange | null>(null);
  const [justCompletedNotice, setJustCompletedNotice] = useState(false);
  const [completedSegments, setCompletedSegments] = useState<number[]>([]);
  const [completedCount, setCompletedCount] = useState(0);
  const [activeCursorPos, setActiveCursorPos] = useState(0);
  const [hasValidCursor, setHasValidCursor] = useState(false);
  const [copiedBanner, setCopiedBanner] = useState('');

  // TODO Fase 2: Carga y extracción de archivos PDF (expo-document-picker + extractor local)
  // TODO Fase 2: Dictado por voz (STT) y botón de modo Texto a voz / Voz a texto
  // TODO Fase 2: Sincronización de progreso y preferencias con Google Drive

  const textRef = useRef('');
  const activeBookRef = useRef<ActiveBookMeta | null>(null);
  const completedSegmentsRef = useRef<number[]>([]);
  const completedCountRef = useRef(0);
  const passAwardedRef = useRef(false);
  const stateRef = useRef({ fontSize, rate, chunkMaxChars, voiceName });
  const scrollViewRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const textInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setChunkIndicatorRef = useRef<(msg: string) => void>(() => {});
  const engineRefsProxy = useRef<{
    pendingCursorPosRef: { current: number };
    lastReadOffsetRef: { current: number };
    hasValidCursorRef: { current: boolean };
  } | null>(null);

  useEffect(() => {
    textRef.current = text;
  }, [text]);
  useEffect(() => {
    activeBookRef.current = activeBook;
  }, [activeBook]);
  useEffect(() => {
    completedSegmentsRef.current = completedSegments;
  }, [completedSegments]);
  useEffect(() => {
    completedCountRef.current = completedCount;
  }, [completedCount]);
  useEffect(() => {
    stateRef.current = { fontSize, rate, chunkMaxChars, voiceName };
  }, [fontSize, rate, chunkMaxChars, voiceName]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const showTransientNotice = useCallback((message: string) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setCopiedBanner(message);
    noticeTimerRef.current = setTimeout(() => {
      setCopiedBanner('');
      noticeTimerRef.current = null;
    }, 2200);
  }, []);

  const saveState = useCallback(() => {
    const curText = textRef.current;
    const curBook = activeBookRef.current;
    const refs = engineRefsProxy.current;
    const totalSegments = getTotalSegmentsForLength(curText.length) as number;
    const cursorPos = refs ? Math.max(0, Math.min(curText.length, refs.pendingCursorPosRef.current)) : 0;
    const lastReadOffset = refs ? Math.max(0, Math.min(curText.length, refs.lastReadOffsetRef.current)) : 0;

    if (curBook?.key && curText.length > 0) {
      saveBookProgressEntry(curBook.key, {
        cursorPos,
        lastReadOffset,
        totalLength: curText.length,
        totalSegments,
        completedSegments: completedSegmentsRef.current,
        completedCount: completedCountRef.current,
      });
    }

    const payload: SavedReaderState = {
      ...stateRef.current,
      text: curText,
      activeBook: curBook,
      cursorPos,
      lastReadOffset,
      completedSegments: completedSegmentsRef.current,
      completedCount: completedCountRef.current,
      hasValidCursor: Boolean(refs?.hasValidCursorRef.current) || cursorPos > 0,
      updatedAt: Date.now(),
    };

    void writeStorageItem(STORAGE_KEY, JSON.stringify(payload));
  }, []);

  const handleHighlightChange = useCallback((chunk: TextRange | null, word: TextRange | null) => {
    setHighlightChunk(chunk);
    setHighlightWord(word);
    if (word && typeof word.start === 'number') {
      setActiveCursorPos(word.start);
      setHasValidCursor(word.start > 0);
    } else if (chunk && typeof chunk.start === 'number') {
      setActiveCursorPos(chunk.start);
      setHasValidCursor(chunk.start > 0);
    }
  }, []);

  const handleChunkCompleted = useCallback(
    (chunkObj: ChunkItem) => {
      const curText = textRef.current;
      if (!curText.length || !chunkObj) return;

      const totalSegments = getTotalSegmentsForLength(curText.length) as number;
      if (totalSegments <= 0) return;

      const newlyFinished = getSegmentsForRange(
        chunkObj.start,
        chunkObj.end,
        curText.length,
        totalSegments
      ) as number[];
      if (!newlyFinished.length) return;

      const merged = new Set(completedSegmentsRef.current);
      let changed = false;
      for (const seg of newlyFinished) {
        if (!merged.has(seg)) {
          merged.add(seg);
          changed = true;
        }
      }
      if (!changed) return;

      const nextSegments = Array.from(merged).sort((a, b) => a - b);
      completedSegmentsRef.current = nextSegments;
      setCompletedSegments(nextSegments);

      const curBook = activeBookRef.current;
      let nextCount = completedCountRef.current;
      let lastCompletedAt: number | null = null;

      if (curBook?.key && nextSegments.length >= totalSegments && !passAwardedRef.current) {
        passAwardedRef.current = true;
        nextCount += 1;
        completedCountRef.current = nextCount;
        setCompletedCount(nextCount);
        setJustCompletedNotice(true);
        lastCompletedAt = Date.now();
      }

      if (curBook?.key) {
        const refs = engineRefsProxy.current;
        saveBookProgressEntry(curBook.key, {
          cursorPos: refs ? refs.pendingCursorPosRef.current : chunkObj.end,
          lastReadOffset: refs ? refs.lastReadOffsetRef.current : chunkObj.end,
          totalLength: curText.length,
          totalSegments,
          completedSegments: nextSegments,
          completedCount: nextCount,
          ...(lastCompletedAt ? { lastCompletedAt } : {}),
        });
        bumpProgressVersion();
      }

      saveState();
    },
    [bumpProgressVersion, saveState]
  );

  const engine = useSpeechEngine({
    textRef,
    chunkMaxChars,
    rate,
    voiceName,
    onSaveState: saveState,
    onSetVoiceName: setVoiceName,
    onHighlightChange: handleHighlightChange,
    onChunkCompleted: handleChunkCompleted,
    onChunkCompleteAll: (totalChunks) => {
      const totalSegments = getTotalSegmentsForLength(textRef.current.length) as number;
      const done = completedSegmentsRef.current.length;
      if (totalSegments > 0 && done >= totalSegments) {
        setChunkIndicatorRef.current(
          activeBookRef.current
            ? '★ ¡Libro completado al 100%!'
            : `Lectura finalizada (${totalChunks} ${totalChunks === 1 ? 'bloque' : 'bloques'})`
        );
      } else {
        const pct = totalSegments > 0 ? Math.round((done / totalSegments) * 100) : 0;
        setChunkIndicatorRef.current(
          `Llegaste al final (${totalChunks} bloques) • Progreso real: ${pct}% (${done}/${totalSegments})`
        );
      }
    },
  });

  const {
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
    restartCurrentChunk,
    pendingCursorPosRef,
    lastReadOffsetRef,
    hasValidCursorRef,
    isPlayingRef,
  } = engine;

  useEffect(() => {
    setChunkIndicatorRef.current = setChunkIndicator;
  }, [setChunkIndicator]);

  useEffect(() => {
    engineRefsProxy.current = {
      pendingCursorPosRef,
      lastReadOffsetRef,
      hasValidCursorRef,
    };
  }, [hasValidCursorRef, lastReadOffsetRef, pendingCursorPosRef]);

  // Hidratación inicial desde AsyncStorage
  useEffect(() => {
    let mounted = true;
    const hydrate = async () => {
      try {
        const progressMap = (await hydrateBookProgress()) as Record<
          string,
          { completedSegments?: number[]; completedCount?: number }
        >;
        const raw = await readStorageItem(STORAGE_KEY);
        const initial: SavedReaderState = raw ? (JSON.parse(raw) as SavedReaderState) : {};
        if (!mounted) return;

        const nextBook = initial.activeBook?.title ? initial.activeBook : null;
        const nextText = typeof initial.text === 'string' ? initial.text : '';
        const progressEntry = nextBook?.key ? progressMap[nextBook.key] : null;

        if (nextBook) setActiveBook(nextBook);
        if (nextText) {
          setText(nextText);
          textRef.current = nextText;
        }
        if (typeof initial.fontSize === 'number') {
          setFontSize(clampFontSize(initial.fontSize));
        }
        if (typeof initial.rate === 'number') {
          setRate(clampRate(initial.rate));
        }
        if (typeof initial.chunkMaxChars === 'number') {
          const clamped = Math.min(
            MAX_CHUNK_CHARS,
            Math.max(MIN_CHUNK_CHARS, Math.round(initial.chunkMaxChars / 10) * 10)
          );
          setChunkMaxChars(clamped);
        }
        if (typeof initial.voiceName === 'string' && initial.voiceName) {
          setVoiceName(initial.voiceName);
        }

        const nextSegs = Array.isArray(progressEntry?.completedSegments)
          ? progressEntry.completedSegments
          : Array.isArray(initial.completedSegments)
            ? initial.completedSegments
            : [];
        const nextCount = Math.max(
          0,
          Number(progressEntry?.completedCount ?? initial.completedCount ?? 0)
        );
        completedSegmentsRef.current = nextSegs;
        setCompletedSegments(nextSegs);
        completedCountRef.current = nextCount;
        setCompletedCount(nextCount);

        const rawCursor = typeof initial.cursorPos === 'number' ? initial.cursorPos : 0;
        const rawOffset = typeof initial.lastReadOffset === 'number' ? initial.lastReadOffset : 0;
        const chosen = Math.max(0, Math.min(nextText.length, rawCursor > 0 ? rawCursor : rawOffset));
        pendingCursorPosRef.current = chosen;
        lastReadOffsetRef.current = rawOffset > 0 ? Math.min(nextText.length, rawOffset) : chosen;
        hasValidCursorRef.current = Boolean(initial.hasValidCursor) || chosen > 0;
        setActiveCursorPos(chosen);
        setHasValidCursor(Boolean(initial.hasValidCursor) || chosen > 0);

        const totalSeg = getTotalSegmentsForLength(nextText.length) as number;
        if (totalSeg > 0 && nextSegs.length >= totalSeg) {
          passAwardedRef.current = true;
        }
      } catch {
        // Iniciar con estado limpio si los datos guardados no son válidos
      } finally {
        if (mounted) setIsHydrated(true);
      }
    };

    void hydrate();
    return () => {
      mounted = false;
    };
  }, [hasValidCursorRef, lastReadOffsetRef, pendingCursorPosRef]);

  useEffect(() => {
    if (!isHydrated) return;
    saveState();
  }, [activeBook, chunkMaxChars, fontSize, isHydrated, rate, saveState, text, voiceName]);

  const resetLocalProgress = useCallback(() => {
    completedSegmentsRef.current = [];
    setCompletedSegments([]);
    completedCountRef.current = 0;
    setCompletedCount(0);
    passAwardedRef.current = false;
    setJustCompletedNotice(false);
    setActiveCursorPos(0);
    setHasValidCursor(false);
  }, []);

  const handleListenBookTxt = useCallback(
    async (book: BookItem, sourceUrl: string) => {
      const bookKey = getBookProgressKey(book) as string;
      const nextBookMeta: ActiveBookMeta = {
        key: bookKey,
        id: book.id || '',
        title: book.title || 'Sin título',
        authors: book.authors || 'Autor no especificado',
        year: book.year || '',
        coverUrl: book.coverUrl || '',
      };

      saveState();
      setIsDownloadingTxt(true);
      setIsEditing(false);
      if (isPlayingRef.current) stopSpeech(false);
      clearHighlight();
      setChunkIndicator(`Descargando "${nextBookMeta.title}"...`);

      try {
        const rawTxt = (await fetchBookTextByUrl(sourceUrl)) as string;
        const cleaned = cleanTextForTTS(rawTxt, { preserveFormatting: true }) as string;

        const allProgress = loadAllBookProgress() as Record<
          string,
          { cursorPos?: number; lastReadOffset?: number }
        >;
        const savedEntry = allProgress[bookKey];
        const metrics = computeProgressMetrics(savedEntry, cleaned.length);
        const rawSavedOffset = Number(savedEntry?.cursorPos || savedEntry?.lastReadOffset || 0);
        const resumeOffset =
          rawSavedOffset > 0 && rawSavedOffset < cleaned.length ? rawSavedOffset : 0;

        setActiveBook(nextBookMeta);
        activeBookRef.current = nextBookMeta;
        setText(cleaned);
        textRef.current = cleaned;

        completedSegmentsRef.current = metrics.completedSegments;
        setCompletedSegments(metrics.completedSegments);
        completedCountRef.current = metrics.completedCount;
        setCompletedCount(metrics.completedCount);
        passAwardedRef.current = metrics.isCompletedNow;
        setJustCompletedNotice(metrics.isCompletedNow);

        pendingCursorPosRef.current = resumeOffset;
        lastReadOffsetRef.current = resumeOffset;
        hasValidCursorRef.current = resumeOffset > 0;
        setActiveCursorPos(resumeOffset);
        setHasValidCursor(resumeOffset > 0);
        saveState();

        scrollViewRef.current?.scrollTo({ y: 0, animated: true });
        startSpeech(null, cleaned, resumeOffset);
      } catch (err) {
        setChunkIndicator('Error al cargar libro');
        const message = err instanceof Error ? err.message : 'Error de red';
        Alert.alert(
          'No se pudo cargar el libro',
          `No se pudo descargar el texto de "${nextBookMeta.title}": ${message}`
        );
      } finally {
        setIsDownloadingTxt(false);
      }
    },
    [
      clearHighlight,
      hasValidCursorRef,
      isPlayingRef,
      lastReadOffsetRef,
      pendingCursorPosRef,
      saveState,
      setChunkIndicator,
      startSpeech,
      stopSpeech,
    ]
  );

  // Recibir libros seleccionados desde la pestaña Libros
  useEffect(() => {
    if (!pendingBookRequest || !isHydrated) return;
    const { book, sourceUrl } = pendingBookRequest;
    clearPendingBookRequest();
    const id = setTimeout(() => {
      void handleListenBookTxt(book, sourceUrl);
    }, 0);
return () => clearTimeout(id);
  }, [clearPendingBookRequest, handleListenBookTxt, isHydrated, pendingBookRequest]);

  // Auto-scroll suave aproximado cuando avanza el resaltado
  useEffect(() => {
    if (!autoScroll || !isPlaying || isEditing || !highlightChunk || !text.length) return;
    const ratio = Math.max(0, Math.min(1, highlightChunk.start / text.length));
    const estimatedTotalHeight = Math.max(0, (text.length / 42) * (fontSize * 1.45));
    const targetY = Math.max(0, estimatedTotalHeight * ratio - 120);
    scrollViewRef.current?.scrollTo({ y: targetY, animated: true });
  }, [autoScroll, fontSize, highlightChunk, isEditing, isPlaying, text.length]);

  const handleTextChange = useCallback(
    (nextText: string) => {
      setText(nextText);
      textRef.current = nextText;
      if (!activeBookRef.current) {
        resetLocalProgress();
      }
      if (isPlayingRef.current) {
        stopSpeech(true);
      }
      saveState();
    },
    [isPlayingRef, resetLocalProgress, saveState, stopSpeech]
  );

  const handleStartFromCursor = useCallback(() => {
    if (!textRef.current.trim()) {
      setIsEditing(true);
      setTimeout(() => textInputRef.current?.focus(), 60);
      return;
    }
    setIsEditing(false);
    startSpeech(null, textRef.current, null);
  }, [startSpeech]);

  const handleRestartBookFromStart = useCallback(() => {
    if (!textRef.current.trim()) return;
    if (isPlayingRef.current) stopSpeech(false);
    clearHighlight();
    pendingCursorPosRef.current = 0;
    lastReadOffsetRef.current = 0;
    hasValidCursorRef.current = false;
    setActiveCursorPos(0);
    setHasValidCursor(false);
    completedSegmentsRef.current = [];
    setCompletedSegments([]);
    passAwardedRef.current = false;
    setJustCompletedNotice(false);

    if (activeBookRef.current?.key) {
      saveBookProgressEntry(activeBookRef.current.key, {
        cursorPos: 0,
        lastReadOffset: 0,
        totalLength: textRef.current.length,
        totalSegments: getTotalSegmentsForLength(textRef.current.length),
        completedSegments: [],
        completedCount: completedCountRef.current,
      });
      bumpProgressVersion();
    }
    saveState();
    setIsEditing(false);
    scrollViewRef.current?.scrollTo({ y: 0, animated: true });
    startSpeech(null, textRef.current, 0);
  }, [
    bumpProgressVersion,
    clearHighlight,
    hasValidCursorRef,
    isPlayingRef,
    lastReadOffsetRef,
    pendingCursorPosRef,
    saveState,
    startSpeech,
    stopSpeech,
  ]);

  const handlePaste = useCallback(async () => {
    try {
      const clip = await Clipboard.getStringAsync();
      if (!clip?.trim()) {
        showTransientNotice('Portapapeles vacío');
        return;
      }
      const cleaned = cleanTextForTTS(clip) as string;
      if (isPlayingRef.current) stopSpeech(false);
      clearHighlight();
      setActiveBook(null);
      activeBookRef.current = null;
      resetLocalProgress();
      setText(cleaned);
      textRef.current = cleaned;
      pendingCursorPosRef.current = 0;
      lastReadOffsetRef.current = 0;
      hasValidCursorRef.current = false;
      saveState();
      showTransientNotice('Texto pegado');
    } catch {
      Alert.alert('Portapapeles', 'No se pudo leer el portapapeles. Pega el texto manualmente en el editor.');
    }
  }, [
    clearHighlight,
    hasValidCursorRef,
    isPlayingRef,
    lastReadOffsetRef,
    pendingCursorPosRef,
    resetLocalProgress,
    saveState,
    showTransientNotice,
    stopSpeech,
  ]);

  const handleClear = useCallback(() => {
    stopSpeech(false);
    clearHighlight();
    setActiveBook(null);
    activeBookRef.current = null;
    resetLocalProgress();
    setText('');
    textRef.current = '';
    pendingCursorPosRef.current = 0;
    lastReadOffsetRef.current = 0;
    hasValidCursorRef.current = false;
    setChunkIndicator('Sin cola activa');
    saveState();
    setIsEditing(true);
    setTimeout(() => textInputRef.current?.focus(), 60);
  }, [
    clearHighlight,
    hasValidCursorRef,
    lastReadOffsetRef,
    pendingCursorPosRef,
    resetLocalProgress,
    saveState,
    setChunkIndicator,
    stopSpeech,
  ]);

  const handleClearPasteRead = useCallback(async () => {
    stopSpeech(false);
    clearHighlight();
    setActiveBook(null);
    activeBookRef.current = null;
    resetLocalProgress();
    setText('');
    textRef.current = '';
    pendingCursorPosRef.current = 0;
    lastReadOffsetRef.current = 0;
    hasValidCursorRef.current = false;
    saveState();

    try {
      const clip = await Clipboard.getStringAsync();
      const cleaned = cleanTextForTTS(clip || '') as string;
      if (!cleaned.trim()) {
        showTransientNotice('Portapapeles vacío');
        setIsEditing(true);
        setTimeout(() => textInputRef.current?.focus(), 60);
        return;
      }
      setText(cleaned);
      textRef.current = cleaned;
      setIsEditing(false);
      saveState();
      startSpeech(null, cleaned, 0);
    } catch {
      Alert.alert('Portapapeles', 'No se pudo leer el portapapeles.');
      setIsEditing(true);
    }
  }, [
    clearHighlight,
    hasValidCursorRef,
    lastReadOffsetRef,
    pendingCursorPosRef,
    resetLocalProgress,
    saveState,
    showTransientNotice,
    startSpeech,
    stopSpeech,
  ]);

  const handleChangeRate = useCallback(
    (nextRate: number) => {
      const clamped = clampRate(nextRate);
      setRate(clamped);
      setTimeout(() => restartCurrentChunk(), 0);
    },
    [restartCurrentChunk]
  );

  const handleSelectVoice = useCallback(
    (nextVoiceId: string) => {
      setVoiceName(nextVoiceId);
      setTimeout(() => restartCurrentChunk(), 0);
    },
    [restartCurrentChunk]
  );

  const wordCount = useMemo(() => (text.trim() ? text.trim().split(/\s+/).length : 0), [text]);

  const blocksFromCursor = useMemo(() => {
    if (!text.length) return 0;
    const startPos = getStartIndexFromCursor(text, activeCursorPos, hasValidCursor) as number;
    return (splitTextIntoIndexedChunks(text, startPos, chunkMaxChars) as ChunkItem[]).length;
  }, [activeCursorPos, chunkMaxChars, hasValidCursor, text]);

  const progressMetrics = useMemo(() => {
    const totalSegments = getTotalSegmentsForLength(text.length) as number;
    const validCompleted = completedSegments.filter((idx) => idx >= 0 && idx < totalSegments);
    const completedBlocks = validCompleted.length;
    const remainingBlocks = Math.max(0, totalSegments - completedBlocks);
    const percent =
      totalSegments > 0
        ? Math.min(100, Math.round((completedBlocks / totalSegments) * 100))
        : Math.round(progress || 0);
    const currentBlock =
      totalSegments > 0 && text.length > 0
        ? (getSegmentIndexForOffset(activeCursorPos, text.length, totalSegments) as number)
        : 0;
    const hasActiveBook = Boolean(activeBook);
    const isCompletedNow = totalSegments > 0 && completedBlocks >= totalSegments;

    return {
      hasActiveBook,
      totalSegments,
      completedSegments: validCompleted,
      completedSet: new Set(validCompleted),
      completedBlocks,
      remainingBlocks,
      percent,
      currentBlock,
      completedCount: hasActiveBook ? completedCount : 0,
      isCompletedNow,
      isEverCompleted: hasActiveBook && (completedCount > 0 || isCompletedNow),
    };
  }, [activeBook, activeCursorPos, completedCount, completedSegments, progress, text.length]);

  const isGoldBanner = progressMetrics.isEverCompleted;
  const isBookCompleted = Boolean(activeBook && progressMetrics.isCompletedNow);

  const selectedVoiceLabel = useMemo(() => {
    if (!voices.length) return 'Voz predeterminada';
    const match = voices.find((v) => v.identifier === voiceName || v.name === voiceName);
    if (!match) return voices[0].name || voices[0].identifier;
    return `${match.name || match.identifier} (${match.language})`;
  }, [voiceName, voices]);

  const statusMeta = useMemo(() => {
    if (isDownloadingTxt) return { label: 'Descargando...', color: Palette.sky300, bg: 'rgba(125, 211, 252, 0.14)' };
    if (isPlaying && !isPaused) return { label: 'Leyendo', color: Palette.emerald300, bg: 'rgba(16, 185, 129, 0.16)' };
    if (isPaused) return { label: 'Pausado', color: Palette.amber300, bg: 'rgba(251, 191, 36, 0.16)' };
    return { label: 'Listo', color: Palette.slate300, bg: Palette.slate800 };
  }, [isDownloadingTxt, isPaused, isPlaying]);

  const highlightedContent = useMemo(() => {
    if (!text) return null;
    if (!highlightChunk) {
      return (
        <Text style={[styles.readerText, { fontSize, lineHeight: Math.round(fontSize * 1.52) }]}>
          {text}
        </Text>
      );
    }

    const cStart = Math.max(0, Math.min(text.length, highlightChunk.start));
    const cEnd = Math.max(cStart, Math.min(text.length, highlightChunk.end));
    const before = text.slice(0, cStart);
    const after = text.slice(cEnd);

    let chunkContent: React.ReactNode;
    if (highlightWord && highlightWord.end > highlightWord.start) {
      const wStart = Math.max(cStart, Math.min(cEnd, highlightWord.start));
      const wEnd = Math.max(wStart, Math.min(cEnd, highlightWord.end));
      chunkContent = (
        <Text style={styles.activeChunkMark}>
          {text.slice(cStart, wStart)}
          <Text style={styles.activeWordMark}>{text.slice(wStart, wEnd)}</Text>
          {text.slice(wEnd, cEnd)}
        </Text>
      );
    } else {
      chunkContent = <Text style={styles.activeChunkMark}>{text.slice(cStart, cEnd)}</Text>;
    }

    return (
      <Text style={[styles.readerText, { fontSize, lineHeight: Math.round(fontSize * 1.52) }]}>
        {before}
        {chunkContent}
        {after}
      </Text>
    );
  }, [fontSize, highlightChunk, highlightWord, text]);

  const primaryBtnLabel = isPlaying && !isPaused ? 'Pausar' : isPaused ? 'Reanudar' : 'Leer';
  const primaryBtnIcon = isPlaying && !isPaused ? '❚❚' : '▶';

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {/* Header compacto */}
        <View style={styles.header}>
          <View style={styles.headerTitleWrap}>
            <Text style={styles.brandTitle}>Texto a Voz</Text>
            <Text style={styles.brandSubtitle}>Lector TTS móvil</Text>
          </View>
          <View style={[styles.statusBadge, { backgroundColor: statusMeta.bg }]}>
            <View style={[styles.statusDot, { backgroundColor: statusMeta.color }]} />
            <Text style={[styles.statusText, { color: statusMeta.color }]}>{statusMeta.label}</Text>
          </View>
        </View>

        <ScrollView
          ref={scrollViewRef}
          style={styles.flex}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled">
          {/* Banner del libro actual */}
          {activeBook ? (
            <View style={[styles.bookBanner, isGoldBanner && styles.bookBannerGold]}>
              <View style={styles.bookBannerRow}>
                {activeBook.coverUrl ? (
                  <Image
                    source={{ uri: activeBook.coverUrl }}
                    style={[styles.bookCover, isGoldBanner && styles.bookCoverGold]}
                  />
                ) : null}
                <View style={styles.bookBannerInfo}>
                  <View style={styles.badgeRow}>
                    <View
                      style={[
                        styles.bookBadge,
                        progressMetrics.isCompletedNow
                          ? styles.bookBadgeGoldStrong
                          : isGoldBanner
                            ? styles.bookBadgeGold
                            : styles.bookBadgeIndigo,
                      ]}>
                      <Text
                        style={[
                          styles.bookBadgeText,
                          progressMetrics.isCompletedNow
                            ? styles.textAmber200
                            : isGoldBanner
                              ? styles.textAmber300
                              : styles.textIndigo300,
                        ]}>
                        {progressMetrics.isCompletedNow
                          ? '★ Libro completado • 100%'
                          : `Libro actual • ${progressMetrics.percent}%`}
                      </Text>
                    </View>
                    {progressMetrics.completedCount > 0 ? (
                      <View style={styles.bookBadgeGoldStrong}>
                        <Text style={[styles.bookBadgeText, styles.textAmber200]}>
                          ★ {formatCompletionLabel(progressMetrics.completedCount)}
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  <Text
                    numberOfLines={2}
                    style={[styles.bookTitle, isGoldBanner && styles.textAmber100]}>
                    {activeBook.title}
                  </Text>
                  <Text numberOfLines={1} style={styles.bookMeta}>
                    {activeBook.authors}
                    {activeBook.year ? ` • ${activeBook.year}` : ''} •{' '}
                    <Text
                      style={
                        progressMetrics.isCompletedNow ? styles.textAmber300 : styles.textEmerald300
                      }>
                      {progressMetrics.completedBlocks}/{progressMetrics.totalSegments} bloques
                    </Text>
                  </Text>
                </View>
              </View>

              <View style={styles.bookBannerActions}>
                <Pressable
                  onPress={handleRestartBookFromStart}
                  style={({ pressed }) => [
                    styles.restartBtn,
                    isGoldBanner && styles.restartBtnGold,
                    pressed && styles.pressed,
                  ]}>
                  <Text style={[styles.restartBtnText, isGoldBanner && styles.textAmber100]}>
                    {progressMetrics.isCompletedNow ? 'Leer de nuevo' : 'Desde el inicio'}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setActiveBook(null);
                    setJustCompletedNotice(false);
                  }}
                  style={({ pressed }) => [styles.dismissBookBtn, pressed && styles.pressed]}>
                  <Text style={styles.dismissBookBtnText}>✕</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {activeBook && justCompletedNotice && progressMetrics.isCompletedNow ? (
            <View style={styles.congratsBanner}>
              <Text style={styles.congratsText}>
                ★ ¡Completaste el 100% de los bloques de este libro
                {progressMetrics.completedCount > 0
                  ? ` (${formatCompletionLabel(progressMetrics.completedCount)})`
                  : ''}
                !
              </Text>
              <Pressable
                onPress={() => setJustCompletedNotice(false)}
                style={({ pressed }) => [styles.congratsCloseBtn, pressed && styles.pressed]}>
                <Text style={styles.congratsCloseText}>Cerrar</Text>
              </Pressable>
            </View>
          ) : null}

          {/* Tarjeta principal del lector */}
          <View style={styles.editorCard}>
            {/* Barra de herramientas */}
            <View style={styles.toolbar}>
              <View style={styles.fontGroup}>
                <Pressable
                  onPress={() => setFontSize((prev) => clampFontSize(prev - 2))}
                  style={({ pressed }) => [styles.fontBtn, pressed && styles.pressed]}>
                  <Text style={styles.fontBtnText}>A−</Text>
                </Pressable>
                <Pressable onPress={() => setFontSize(DEFAULT_FONT_SIZE)}>
                  <Text style={styles.fontSizeLabel}>{fontSize}px</Text>
                </Pressable>
                <Pressable
                  onPress={() => setFontSize((prev) => clampFontSize(prev + 2))}
                  style={({ pressed }) => [styles.fontBtn, pressed && styles.pressed]}>
                  <Text style={styles.fontBtnText}>A+</Text>
                </Pressable>
              </View>

              <Pressable
                onPress={() => setIsEditing((prev) => !prev)}
                style={({ pressed }) => [
                  styles.toolBtn,
                  isEditing && styles.toolBtnActive,
                  pressed && styles.pressed,
                ]}>
                <Text style={[styles.toolBtnText, isEditing && styles.textIndigo300]}>
                  {isEditing ? 'Ver resaltado' : 'Editar'}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => setAutoScroll((prev) => !prev)}
                style={({ pressed }) => [
                  styles.toolBtn,
                  autoScroll && styles.toolBtnActive,
                  pressed && styles.pressed,
                ]}>
                <Text style={[styles.toolBtnText, autoScroll && styles.textIndigo300]}>
                  Auto-scroll
                </Text>
              </Pressable>
            </View>

            <View style={styles.actionsRow}>
              <Pressable
                onPress={() => void handlePaste()}
                style={({ pressed }) => [styles.toolBtn, pressed && styles.pressed]}>
                <Text style={styles.toolBtnText}>Pegar</Text>
              </Pressable>
              <Pressable
                onPress={handleClear}
                style={({ pressed }) => [styles.toolBtnDanger, pressed && styles.pressed]}>
                <Text style={styles.toolBtnDangerText}>Limpiar</Text>
              </Pressable>
              <Pressable
                onPress={() => void handleClearPasteRead()}
                style={({ pressed }) => [styles.toolBtnAccent, pressed && styles.pressed]}>
                <Text style={styles.toolBtnAccentText}>Limpiar, pegar y leer</Text>
              </Pressable>
            </View>

            {copiedBanner ? (
              <View style={styles.noticeStrip}>
                <Text style={styles.noticeStripText}>{copiedBanner}</Text>
              </View>
            ) : null}

            {/* Área de texto / resaltado */}
            <View style={styles.textAreaWrap}>
              {isDownloadingTxt ? (
                <View style={styles.loadingOverlay}>
                  <ActivityIndicator size="large" color={Palette.indigo400} />
                  <Text style={styles.loadingText}>{chunkIndicator}</Text>
                </View>
              ) : isEditing || !text ? (
                <TextInput
                  ref={textInputRef}
                  multiline
                  textAlignVertical="top"
                  value={text}
                  onChangeText={handleTextChange}
                  onSelectionChange={(e) => {
                    const pos = e.nativeEvent.selection.start;
                    if (typeof pos === 'number' && !isPlaying) {
                      pendingCursorPosRef.current = pos;
                      lastReadOffsetRef.current = pos;
                      setActiveCursorPos(pos);
                      setHasValidCursor(pos > 0);
                    }
                  }}
                  placeholder="Escribe o pega aquí un texto, o elige un libro desde la pestaña Libros para escucharlo..."
                  placeholderTextColor={Palette.slate500}
                  style={[
                    styles.textInput,
                    { fontSize, lineHeight: Math.round(fontSize * 1.52) },
                  ]}
                />
              ) : (
                <Pressable
                  onPress={() => {
                    if (!isPlaying) setIsEditing(true);
                  }}
                  style={styles.readerPressable}>
                  {highlightedContent}
                  {!isPlaying ? (
                    <Text style={styles.tapHint}>Toca el texto para editarlo</Text>
                  ) : null}
                </Pressable>
              )}
            </View>

            {/* Panel de progreso segmentado */}
            <View
              style={[
                styles.progressPanel,
                isBookCompleted && styles.progressPanelGold,
              ]}>
              <View style={styles.progressHeader}>
                <Text
                  style={[
                    styles.progressPercent,
                    isBookCompleted && styles.textAmber300,
                  ]}>
                  {progressMetrics.percent}%
                </Text>
                <View style={styles.progressHeaderInfo}>
                  <View style={styles.badgeRow}>
                    <Text style={styles.progressTitle}>
                      {isBookCompleted
                        ? '★ Libro completado al 100%'
                        : progressMetrics.isCompletedNow
                          ? 'Lectura finalizada'
                          : activeBook
                            ? 'Progreso real de lectura'
                            : 'Progreso del texto'}
                    </Text>
                    <View
                      style={[
                        styles.chunkChip,
                        isBookCompleted && styles.chunkChipGold,
                      ]}>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.chunkChipText,
                          isBookCompleted && styles.textAmber200,
                        ]}>
                        {chunkIndicator}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.progressSubtitle}>
                    {progressMetrics.totalSegments > 0
                      ? `Bloque ${progressMetrics.currentBlock + 1}/${progressMetrics.totalSegments} • Completados: ${progressMetrics.completedBlocks} • Faltan: ${progressMetrics.remainingBlocks}`
                      : 'Carga un libro o pega un texto para seguir tu progreso.'}
                  </Text>
                  <Text style={styles.progressMeta}>
                    {text.length.toLocaleString('es-ES')} car. • {wordCount.toLocaleString('es-ES')} palabras
                    {text.length > 0 ? ` • ${blocksFromCursor} bloque(s) desde cursor` : ''}
                  </Text>
                </View>
              </View>

              {/* Barra segmentada */}
              <View style={styles.segmentedBar}>
                {progressMetrics.totalSegments > 0 ? (
                  Array.from({ length: progressMetrics.totalSegments }, (_, idx) => {
                    const isDone = progressMetrics.completedSet.has(idx);
                    const isCurrent = idx === progressMetrics.currentBlock;
                    let segColor: string = Palette.slate800;
                    if (isBookCompleted) {
                      segColor = isCurrent ? Palette.amber200 : Palette.amber400;
                    } else if (progressMetrics.isCompletedNow) {
                      segColor = Palette.emerald500;
                    } else if (isCurrent) {
                      segColor = Palette.indigo400;
                    } else if (isDone) {
                      segColor = Palette.emerald500;
                    }
                    return (
                      <View
                        key={idx}
                        style={[styles.segmentBlock, { backgroundColor: segColor }]}
                      />
                    );
                  })
                ) : (
                  <View style={[styles.segmentBlock, { backgroundColor: Palette.slate800 }]} />
                )}
              </View>
            </View>
          </View>
        </ScrollView>

        {/* Barra inferior fija de controles TTS */}
        <View style={styles.controlsBar}>
          <View style={styles.controlsTopRow}>
            <Pressable
              onPress={isPlaying ? togglePause : handleStartFromCursor}
              style={({ pressed }) => [
                styles.primaryBtn,
                isPlaying && !isPaused ? styles.primaryBtnAmber : styles.primaryBtnIndigo,
                pressed && styles.pressed,
              ]}>
              <Text style={styles.primaryBtnIcon}>{primaryBtnIcon}</Text>
              <Text style={styles.primaryBtnText}>{primaryBtnLabel}</Text>
            </Pressable>

            <View style={styles.rateGroup}>
              <Pressable
                onPress={() => handleChangeRate(rate - 0.1)}
                style={({ pressed }) => [styles.rateStepBtn, pressed && styles.pressed]}>
                <Text style={styles.rateStepText}>−</Text>
              </Pressable>
              <Pressable
                onPress={() => handleChangeRate(1.0)}
                style={({ pressed }) => [styles.rateValueBtn, pressed && styles.pressed]}>
                <Text style={styles.rateValueText}>{rate.toFixed(1)}x</Text>
              </Pressable>
              <Pressable
                onPress={() => handleChangeRate(rate + 0.1)}
                style={({ pressed }) => [styles.rateStepBtn, pressed && styles.pressed]}>
                <Text style={styles.rateStepText}>+</Text>
              </Pressable>
            </View>
          </View>

          <Pressable
            onPress={() => {
              void populateVoices();
              setIsVoiceModalOpen(true);
            }}
            style={({ pressed }) => [styles.voiceBtn, pressed && styles.pressed]}>
            <Text style={styles.voiceBtnLabel}>Voz</Text>
            <Text numberOfLines={1} style={styles.voiceBtnValue}>
              {selectedVoiceLabel}
            </Text>
            <Text style={styles.voiceBtnChevron}>▾</Text>
          </Pressable>
        </View>

        <VoicePickerModal
          visible={isVoiceModalOpen}
          voices={voices}
          selectedVoiceId={voiceName}
          onSelect={handleSelectVoice}
          onRefresh={() => void populateVoices()}
          onClose={() => setIsVoiceModalOpen(false)}
        />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  safeArea: {
    flex: 1,
    backgroundColor: Palette.slate950,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: Palette.slate800,
    backgroundColor: Palette.slate950,
  },
  headerTitleWrap: {
    gap: 1,
  },
  brandTitle: {
    color: Palette.white,
    fontSize: 18,
    fontWeight: '800',
  },
  brandSubtitle: {
    color: Palette.slate400,
    fontSize: 11,
    fontWeight: '500',
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: Palette.slate700,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  statusText: {
    fontSize: 12,
    fontWeight: '700',
  },
  scrollContent: {
    padding: 12,
    gap: 12,
    paddingBottom: 20,
  },
  bookBanner: {
    backgroundColor: Palette.slate900,
    borderColor: Palette.slate800,
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
    gap: 10,
  },
  bookBannerGold: {
    backgroundColor: 'rgba(69, 26, 3, 0.55)',
    borderColor: 'rgba(251, 191, 36, 0.6)',
  },
  bookBannerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  bookCover: {
    width: 44,
    height: 62,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Palette.slate700,
    backgroundColor: Palette.slate800,
  },
  bookCoverGold: {
    borderColor: 'rgba(251, 191, 36, 0.7)',
  },
  bookBannerInfo: {
    flex: 1,
    gap: 3,
  },
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  bookBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  bookBadgeIndigo: {
    backgroundColor: 'rgba(99, 102, 241, 0.16)',
    borderColor: 'rgba(99, 102, 241, 0.35)',
  },
  bookBadgeGold: {
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    borderColor: 'rgba(251, 191, 36, 0.4)',
  },
  bookBadgeGoldStrong: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
    backgroundColor: 'rgba(251, 191, 36, 0.2)',
    borderColor: 'rgba(252, 211, 77, 0.6)',
  },
  bookBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  bookTitle: {
    color: Palette.white,
    fontSize: 14,
    fontWeight: '700',
  },
  bookMeta: {
    color: Palette.slate300,
    fontSize: 11,
  },
  bookBannerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
  },
  restartBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: Palette.slate800,
    borderWidth: 1,
    borderColor: Palette.slate700,
  },
  restartBtnGold: {
    backgroundColor: 'rgba(245, 158, 11, 0.2)',
    borderColor: 'rgba(251, 191, 36, 0.5)',
  },
  restartBtnText: {
    color: Palette.slate200,
    fontSize: 12,
    fontWeight: '600',
  },
  dismissBookBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: Palette.slate800,
    borderWidth: 1,
    borderColor: Palette.slate700,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dismissBookBtnText: {
    color: Palette.slate400,
    fontSize: 12,
    fontWeight: '700',
  },
  congratsBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(251, 191, 36, 0.6)',
  },
  congratsText: {
    flex: 1,
    color: Palette.amber100,
    fontSize: 12,
    fontWeight: '700',
  },
  congratsCloseBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: 'rgba(251, 191, 36, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(251, 191, 36, 0.45)',
  },
  congratsCloseText: {
    color: Palette.amber200,
    fontSize: 11,
    fontWeight: '600',
  },
  editorCard: {
    backgroundColor: Palette.slate900,
    borderWidth: 1,
    borderColor: Palette.slate800,
    borderRadius: 16,
    overflow: 'hidden',
  },
  toolbar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.8)',
  },
  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: Palette.slate800,
    backgroundColor: 'rgba(15, 23, 42, 0.8)',
  },
  fontGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: Palette.slate800,
    borderWidth: 1,
    borderColor: Palette.slate700,
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  fontBtn: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  fontBtnText: {
    color: Palette.slate200,
    fontSize: 12,
    fontWeight: '700',
  },
  fontSizeLabel: {
    color: Palette.indigo300,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  toolBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: Palette.slate800,
    borderWidth: 1,
    borderColor: Palette.slate700,
  },
  toolBtnActive: {
    backgroundColor: 'rgba(79, 70, 229, 0.2)',
    borderColor: 'rgba(99, 102, 241, 0.5)',
  },
  toolBtnText: {
    color: Palette.slate200,
    fontSize: 12,
    fontWeight: '600',
  },
  toolBtnDanger: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: Palette.slate800,
    borderWidth: 1,
    borderColor: Palette.slate700,
  },
  toolBtnDangerText: {
    color: Palette.rose300,
    fontSize: 12,
    fontWeight: '600',
  },
  toolBtnAccent: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(79, 70, 229, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(99, 102, 241, 0.45)',
  },
  toolBtnAccentText: {
    color: Palette.indigo300,
    fontSize: 12,
    fontWeight: '700',
  },
  noticeStrip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: 'rgba(16, 185, 129, 0.14)',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(16, 185, 129, 0.35)',
  },
  noticeStripText: {
    color: Palette.emerald300,
    fontSize: 11,
    fontWeight: '600',
  },
  textAreaWrap: {
    minHeight: 280,
    padding: 14,
    backgroundColor: 'rgba(2, 6, 23, 0.35)',
  },
  loadingOverlay: {
    minHeight: 240,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loadingText: {
    color: Palette.slate300,
    fontSize: 13,
    textAlign: 'center',
  },
  textInput: {
    minHeight: 260,
    color: Palette.slate100,
    padding: 0,
  },
  readerPressable: {
    minHeight: 260,
    gap: 12,
  },
  readerText: {
    color: Palette.slate100,
  },
  activeChunkMark: {
    backgroundColor: 'rgba(245, 158, 11, 0.22)',
    color: Palette.amber100,
  },
  activeWordMark: {
    backgroundColor: Palette.amber500,
    color: Palette.slate950,
    fontWeight: '700',
  },
  tapHint: {
    color: Palette.slate500,
    fontSize: 11,
    fontStyle: 'italic',
  },
  progressPanel: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: Palette.slate800,
    backgroundColor: 'rgba(2, 6, 23, 0.72)',
    gap: 10,
  },
  progressPanelGold: {
    backgroundColor: 'rgba(69, 26, 3, 0.38)',
    borderTopColor: 'rgba(251, 191, 36, 0.45)',
  },
  progressHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  progressPercent: {
    color: Palette.emerald400,
    fontSize: 26,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    lineHeight: 30,
  },
  progressHeaderInfo: {
    flex: 1,
    gap: 3,
  },
  progressTitle: {
    color: Palette.white,
    fontSize: 12,
    fontWeight: '700',
  },
  chunkChip: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: 'rgba(99, 102, 241, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(99, 102, 241, 0.3)',
    maxWidth: '100%',
  },
  chunkChipGold: {
    backgroundColor: 'rgba(251, 191, 36, 0.15)',
    borderColor: 'rgba(251, 191, 36, 0.45)',
  },
  chunkChipText: {
    color: Palette.indigo300,
    fontSize: 10,
    fontWeight: '600',
  },
  progressSubtitle: {
    color: Palette.slate300,
    fontSize: 11,
  },
  progressMeta: {
    color: Palette.slate400,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  segmentedBar: {
    width: '100%',
    height: 12,
    borderRadius: 6,
    backgroundColor: Palette.slate900,
    borderWidth: 1,
    borderColor: Palette.slate700,
    padding: 2,
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 1,
    overflow: 'hidden',
  },
  segmentBlock: {
    flex: 1,
    borderRadius: 1,
  },
  controlsBar: {
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 10,
    backgroundColor: Palette.slate900,
    borderTopWidth: 1,
    borderTopColor: Palette.slate800,
    gap: 8,
  },
  controlsTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  primaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 11,
    paddingHorizontal: 16,
    borderRadius: 12,
  },
  primaryBtnIndigo: {
    backgroundColor: Palette.indigo600,
  },
  primaryBtnAmber: {
    backgroundColor: Palette.amber600,
  },
  primaryBtnIcon: {
    color: Palette.white,
    fontSize: 13,
    fontWeight: '800',
  },
  primaryBtnText: {
    color: Palette.white,
    fontSize: 15,
    fontWeight: '700',
  },
  rateGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: Palette.slate950,
    borderWidth: 1,
    borderColor: Palette.slate800,
    borderRadius: 12,
    padding: 4,
  },
  rateStepBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: Palette.slate800,
    borderWidth: 1,
    borderColor: Palette.slate700,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rateStepText: {
    color: Palette.slate100,
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 20,
  },
  rateValueBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: 'rgba(99, 102, 241, 0.2)',
  },
  rateValueText: {
    color: Palette.indigo300,
    fontSize: 13,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  voiceBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: Palette.slate950,
    borderWidth: 1,
    borderColor: Palette.slate700,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  voiceBtnLabel: {
    color: Palette.slate400,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  voiceBtnValue: {
    flex: 1,
    color: Palette.slate200,
    fontSize: 12,
    fontWeight: '600',
  },
  voiceBtnChevron: {
    color: Palette.slate400,
    fontSize: 12,
  },
  textAmber100: { color: Palette.amber100 },
  textAmber200: { color: Palette.amber200 },
  textAmber300: { color: Palette.amber300 },
  textIndigo300: { color: Palette.indigo300 },
  textEmerald300: { color: Palette.emerald300 },
  pressed: {
    opacity: 0.78,
  },
});
