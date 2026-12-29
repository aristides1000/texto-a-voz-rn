import React, { createContext, useCallback, useContext, useState } from 'react';

import type { BookItem, PendingBookRequest } from '../types/app';

interface ReaderContextValue {
  pendingBookRequest: PendingBookRequest | null;
  progressVersion: number;
  bumpProgressVersion: () => void;
  requestListenBookTxt: (book: BookItem, sourceUrl: string) => void;
  clearPendingBookRequest: () => void;
}

const ReaderContext = createContext<ReaderContextValue | null>(null);

export function ReaderProvider({ children }: { children: React.ReactNode }) {
  const [pendingBookRequest, setPendingBookRequest] = useState<PendingBookRequest | null>(null);
  const [progressVersion, setProgressVersion] = useState(0);

  const bumpProgressVersion = useCallback(() => {
    setProgressVersion((v) => v + 1);
  }, []);

  const requestListenBookTxt = useCallback((book: BookItem, sourceUrl: string) => {
    setPendingBookRequest({
      book,
      sourceUrl,
      requestedAt: Date.now(),
    });
  }, []);

  const clearPendingBookRequest = useCallback(() => {
    setPendingBookRequest(null);
  }, []);

  return (
    <ReaderContext.Provider
      value={{
        pendingBookRequest,
        progressVersion,
        bumpProgressVersion,
        requestListenBookTxt,
        clearPendingBookRequest,
      }}>
      {children}
    </ReaderContext.Provider>
  );
}

export function useReaderContext(): ReaderContextValue {
  const ctx = useContext(ReaderContext);
  if (!ctx) {
    throw new Error('useReaderContext debe usarse dentro de ReaderProvider');
  }
  return ctx;
}
