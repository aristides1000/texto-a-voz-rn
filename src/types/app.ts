export interface TextRange {
  start: number;
  end: number;
}

export interface ChunkItem extends TextRange {
  text: string;
}

export interface WordSpan extends TextRange {
  text: string;
  leadingChar: string;
  trailingChar: string;
}

export interface BookItem {
  id: string;
  title: string;
  authors: string;
  year: string;
  pages: number | null;
  ratingNum: number | null;
  categories: string[];
  coverUrl: string | null;
  description: string;
  isEs: boolean;
  langLabel: string;
}

export interface ActiveBookMeta {
  key: string;
  id: string;
  title: string;
  authors: string;
  year: string;
  coverUrl: string;
}

export interface TxtIndexEntry {
  id?: string;
  slug?: string;
  title?: string;
  author?: string;
  language?: string;
  words?: number;
  size_kb?: number;
  year?: string;
  category?: string;
  coverUrl?: string;
  cover?: string;
  file?: string;
  path?: string;
  url?: string;
  source: string;
}

export interface BookProgressEntry {
  cursorPos: number;
  lastReadOffset: number;
  totalLength: number;
  totalSegments: number;
  completedSegments: number[];
  completedCount: number;
  lastCompletedAt: number | null;
  updatedAt?: number;
}

export interface ProgressMetrics {
  hasActiveBook?: boolean;
  totalLength?: number;
  totalSegments: number;
  completedSegments: number[];
  completedSet?: Set<number>;
  completedBlocks: number;
  remainingBlocks: number;
  percent: number;
  completedCount: number;
  isCompletedNow: boolean;
  isEverCompleted: boolean;
  currentBlock: number;
  cursorPos?: number;
  lastCompletedAt?: number | null;
}

export interface SpeechVoiceOption {
  identifier: string;
  name: string;
  language: string;
  quality?: string;
}

export interface SavedReaderState {
  text?: string;
  activeBook?: ActiveBookMeta | null;
  fontSize?: number;
  rate?: number;
  chunkMaxChars?: number;
  voiceName?: string;
  cursorPos?: number;
  lastReadOffset?: number;
  completedSegments?: number[];
  completedCount?: number;
  hasValidCursor?: boolean;
  updatedAt?: number;
}

export interface PendingBookRequest {
  book: BookItem;
  sourceUrl: string;
  requestedAt: number;
}

export interface BookAliasEntry {
  en?: string;
  es?: string;
  aliases?: string[];
  search_query?: string;
}
