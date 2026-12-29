import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PAGE_SIZE } from '@/config/constants';
import { Palette } from '@/constants/theme';
import { useReaderContext } from '@/context/ReaderContext';
import bookAliasesEs from '@/data/book_aliases_es.json';
import {
  deduplicateBooks,
  fetchAllCatalogBooks,
} from '@/services/booksApi';
import { fetchAllTxtIndexes } from '@/services/txtRepoService';
import type { BookAliasEntry, BookItem, TxtIndexEntry } from '@/types/app';
import {
  buildBookFilename,
  buildGoogleAiBookSearchUrl,
  buildGooglePdfSearchUrl,
  findBookAliasEs,
  getSessionSpanishWord,
  normalizeCategoryTag,
  pickRandomSpanishWord,
  saveSessionSpanishWord,
  sortByRatingDescNullsLast,
  translateCategoryToSpanish,
} from '@/utils/bookUtils';
import {
  computeProgressMetrics,
  formatCompletionLabel,
  getBookProgressKey,
  loadAllBookProgress,
} from '@/utils/progressUtils';

const aliasesMap = bookAliasesEs as Record<string, BookAliasEntry>;
const RATING_OPTIONS = [0, 3.0, 3.5, 4.0, 4.5] as const;

function slugifyTitle(text = ''): string {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export default function BooksCatalogScreen() {
  const { requestListenBookTxt, progressVersion } = useReaderContext();

  const [query, setQuery] = useState<string>(() => getSessionSpanishWord() as string);
  const [selectedCategory, setSelectedCategory] = useState('');
  const [minRating, setMinRating] = useState(0);
  const [onlyAvailableTxt, setOnlyAvailableTxt] = useState(false);
  const [catalog, setCatalog] = useState<BookItem[]>([]);
  const [txtIndex, setTxtIndex] = useState<Record<string, TxtIndexEntry>>({});
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [isLoading, setIsLoading] = useState(false);
  const [canFetchMore, setCanFetchMore] = useState(true);
  const [copiedKey, setCopiedKey] = useState('');

  const apiPageRef = useRef(1);
  const catalogRef = useRef<BookItem[]>([]);
  const canFetchMoreRef = useRef(true);
  const isLoadingRef = useRef(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const savedProgressMap = useMemo(() => {
    void progressVersion;
    return loadAllBookProgress() as Record<string, Record<string, unknown>>;
  }, [progressVersion]);

  useEffect(() => {
    void (fetchAllTxtIndexes() as Promise<Record<string, TxtIndexEntry>>).then(setTxtIndex);
  }, []);

  const findTxtEntry = useMemo(() => {
    const byTitleAndAuthor: Record<string, TxtIndexEntry> = {};
    const byTitle: Record<string, TxtIndexEntry> = {};

    for (const [id, meta] of Object.entries(txtIndex)) {
      const baseTitle = slugifyTitle(meta?.title || id.split('--')[0]);
      const baseAuthor = slugifyTitle(meta?.author || id.split('--')[1] || '');
      if (baseTitle && baseAuthor) {
        byTitleAndAuthor[`${baseTitle}--${baseAuthor}`] = meta;
      }
      if (baseTitle && !byTitle[baseTitle]) {
        byTitle[baseTitle] = meta;
      }
    }

    return (book: BookItem): TxtIndexEntry | null => {
      if (book.id && txtIndex[book.id]) return txtIndex[book.id];
      const titleSlug = slugifyTitle(book.title);
      if (!titleSlug) return null;
      if (txtIndex[titleSlug]) return txtIndex[titleSlug];

      const authorSlug = slugifyTitle(book.authors);
      if (authorSlug && byTitleAndAuthor[`${titleSlug}--${authorSlug}`]) {
        return byTitleAndAuthor[`${titleSlug}--${authorSlug}`];
      }

      const titleMeta = byTitle[titleSlug];
      if (titleMeta) {
        const metaAuthor = slugifyTitle(titleMeta.author || '');
        const bookHasNoAuthor =
          !authorSlug || authorSlug.includes('no-especificado') || authorSlug.includes('desconocido');
        if (!metaAuthor || bookHasNoAuthor || authorSlug === metaAuthor) {
          return titleMeta;
        }
      }
      return null;
    };
  }, [txtIndex]);

  const availableTxtBooks = useMemo<BookItem[]>(() => {
    return Object.entries(txtIndex)
      .map(([id, meta]) => {
        const lang = (meta?.language || 'es').toLowerCase();
        const isEs = lang.startsWith('es');
        const details: string[] = [];
        if (meta?.words) details.push(`${Number(meta.words).toLocaleString('es-ES')} palabras`);
        if (meta?.size_kb) details.push(`${meta.size_kb} KB`);
        if (meta?.year) details.push(`Año ${meta.year}`);

        return {
          id,
          title: meta?.title || id,
          authors: meta?.author || 'Autor no especificado',
          categories: meta?.category ? [meta.category] : [],
          description: details.length
            ? `Listo para escuchar al instante • ${details.join(' • ')}.`
            : 'Texto disponible en el repositorio para escuchar al instante.',
          coverUrl: meta?.coverUrl || meta?.cover || null,
          pages: null,
          ratingNum: null,
          isEs,
          langLabel: isEs ? 'ES' : lang.toUpperCase(),
          year: meta?.year || '',
        };
      })
      .sort((a, b) => a.title.localeCompare(b.title, 'es'));
  }, [txtIndex]);

  const categories = useMemo(() => {
    const sourceList = onlyAvailableTxt ? availableTxtBooks : catalog;
    const map = new Map<string, string>();
    for (const book of sourceList) {
      for (const cat of book.categories || []) {
        const clean = normalizeCategoryTag(cat) as string;
        if (clean && !map.has(clean)) {
          map.set(clean, translateCategoryToSpanish(clean) as string);
        }
      }
    }
    return Array.from(map.entries())
      .sort((a, b) => a[1].localeCompare(b[1], 'es'))
      .slice(0, 18);
  }, [availableTxtBooks, catalog, onlyAvailableTxt]);

  const filteredBooks = useMemo(() => {
    if (onlyAvailableTxt) return availableTxtBooks;
    const catLower = selectedCategory.trim().toLowerCase();
    return catalog
      .filter((book) => {
        const matchesCat =
          !catLower ||
          (book.categories || []).some((c) => {
            const cL = c.toLowerCase();
            return cL === catLower || cL.includes(catLower) || catLower.includes(cL);
          });
        const matchesRating =
          minRating <= 0 || (book.ratingNum !== null && book.ratingNum >= minRating);
        return matchesCat && matchesRating;
      })
      .sort(sortByRatingDescNullsLast);
  }, [availableTxtBooks, catalog, minRating, onlyAvailableTxt, selectedCategory]);

  const visibleBooks = useMemo(
    () => (onlyAvailableTxt ? filteredBooks : filteredBooks.slice(0, visibleLimit)),
    [filteredBooks, onlyAvailableTxt, visibleLimit]
  );

  const fetchNextBatch = useCallback(async (q: string, cat: string) => {
    if (isLoadingRef.current || !canFetchMoreRef.current) return;
    isLoadingRef.current = true;
    setIsLoading(true);

    const prevLen = catalogRef.current.length;
    let batch: BookItem[] = [];
    try {
      batch = (await fetchAllCatalogBooks(q, cat, apiPageRef.current)) as BookItem[];
      apiPageRef.current += 1;
    } catch {
      // Continuar con estado previo si falla una petición
    }

    if (!batch.length) {
      canFetchMoreRef.current = false;
      setCanFetchMore(false);
    } else {
      const merged = deduplicateBooks([...catalogRef.current, ...batch]) as BookItem[];
      if (merged.length === prevLen) {
        canFetchMoreRef.current = false;
        setCanFetchMore(false);
      }
      catalogRef.current = merged;
      setCatalog(merged);
    }

    isLoadingRef.current = false;
    setIsLoading(false);
  }, []);

  const resetAndLoad = useCallback(
    async (qOverride: string | null = null, catOverride: string | null = null) => {
      const q = (qOverride !== null ? qOverride : query).trim().replace(/\s+/g, ' ');
      const cat = (catOverride !== null ? catOverride : selectedCategory).trim();
      catalogRef.current = [];
      setCatalog([]);
      setVisibleLimit(PAGE_SIZE);
      apiPageRef.current = 1;
      canFetchMoreRef.current = true;
      setCanFetchMore(true);
      isLoadingRef.current = false;

      await fetchNextBatch(q, cat);
      let safety = 0;
      while (catalogRef.current.length < PAGE_SIZE && canFetchMoreRef.current && safety < 2) {
        safety += 1;
        await fetchNextBatch(q, cat);
      }
    },
    [fetchNextBatch, query, selectedCategory]
  );

  useEffect(() => {
    const id = setTimeout(() => {
      void resetAndLoad(query, '');
    }, 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const statusText = useMemo(() => {
    if (onlyAvailableTxt) {
      return availableTxtBooks.length > 0
        ? `${availableTxtBooks.length} libro(s) TXT listos para escuchar al instante.`
        : 'Aún no hay libros disponibles en el repositorio TXT.';
    }
    if (isLoading) {
      return catalog.length > 0
        ? `Mostrando ${visibleBooks.length} libro(s) • Cargando más...`
        : 'Buscando libros en Open Library y Google Books...';
    }
    if (catalog.length > 0) {
      const spanishCount = visibleBooks.filter((b) => b.isEs).length;
      return `Mostrando ${visibleBooks.length} de ${filteredBooks.length} (${spanishCount} en español) • Mejor rating primero.`;
    }
    return 'No se encontraron libros con esos filtros.';
  }, [
    availableTxtBooks.length,
    catalog.length,
    filteredBooks.length,
    isLoading,
    onlyAvailableTxt,
    visibleBooks,
  ]);

  const handleLoadMore = useCallback(() => {
    if (onlyAvailableTxt || isLoadingRef.current) return;
    setVisibleLimit((prev) => prev + PAGE_SIZE);
    if (visibleLimit + PAGE_SIZE > filteredBooks.length && canFetchMoreRef.current) {
      void fetchNextBatch(query, selectedCategory);
    }
  }, [fetchNextBatch, filteredBooks.length, onlyAvailableTxt, query, selectedCategory, visibleLimit]);

  const handleRandomWord = () => {
    const word = pickRandomSpanishWord(query) as string;
    saveSessionSpanishWord(word);
    setOnlyAvailableTxt(false);
    setQuery(word);
    void resetAndLoad(word, selectedCategory);
  };

  const handleCopyFormat = async (book: BookItem, cardKey: string) => {
    const filename = buildBookFilename(book) as string;
    if (!filename) return;
    await Clipboard.setStringAsync(filename);
    setCopiedKey(cardKey);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => {
      setCopiedKey((prev) => (prev === cardKey ? '' : prev));
    }, 1600);
  };

  const handleOpenBook = (book: BookItem, txtEntry: TxtIndexEntry | null, aliasEntry: BookAliasEntry | null) => {
    if (txtEntry) {
      requestListenBookTxt(book, txtEntry.source);
      router.navigate('/');
      return;
    }
    const url = aliasEntry
      ? (buildGooglePdfSearchUrl(
          aliasEntry.search_query || `${aliasEntry.es || book.title} filetype:pdf`
        ) as string)
      : (buildGoogleAiBookSearchUrl(book.title, book.authors) as string);
    void Linking.openURL(url);
  };

  const renderHeader = () => (
    <View style={styles.headerBlock}>
      <View style={styles.topIntro}>
        <Text style={styles.eyebrow}>Open Library + Google Books • Repositorio TXT</Text>
        <Text style={styles.pageTitle}>Catálogo de libros</Text>
        <Text style={styles.pageSubtitle}>
          Si el libro tiene TXT disponible, ábrelo para escucharlo al instante en el Lector.
        </Text>
      </View>

      <View style={styles.searchCard}>
        <View style={styles.searchTopRow}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={() => {
              setOnlyAvailableTxt(false);
              void resetAndLoad();
            }}
            returnKeyType="search"
            placeholder="Buscar título, tema o autor..."
            placeholderTextColor={Palette.slate500}
            style={styles.searchInput}
          />
          <Pressable
            onPress={() => {
              setOnlyAvailableTxt(false);
              void resetAndLoad();
            }}
            style={({ pressed }) => [styles.searchBtn, pressed && styles.pressed]}>
            <Text style={styles.searchBtnText}>Ir</Text>
          </Pressable>
        </View>

        <View style={styles.filterActionsRow}>
          <Pressable
            onPress={handleRandomWord}
            style={({ pressed }) => [styles.chipBtnIndigo, pressed && styles.pressed]}>
            <Text style={styles.chipBtnIndigoText}>Aleatoria</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              setOnlyAvailableTxt((prev) => !prev);
              setVisibleLimit(PAGE_SIZE);
            }}
            style={({ pressed }) => [
              styles.chipBtn,
              onlyAvailableTxt && styles.chipBtnEmerald,
              pressed && styles.pressed,
            ]}>
            <Text
              style={[
                styles.chipBtnText,
                onlyAvailableTxt && styles.chipBtnEmeraldText,
              ]}>
              Solo TXT ({availableTxtBooks.length})
            </Text>
          </Pressable>
        </View>

        {/* Rating mínimo */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsScroll}>
          {RATING_OPTIONS.map((value) => {
            const active = minRating === value;
            return (
              <Pressable
                key={value}
                onPress={() => {
                  setOnlyAvailableTxt(false);
                  setMinRating(value);
                  setVisibleLimit(PAGE_SIZE);
                }}
                style={({ pressed }) => [
                  styles.chipBtn,
                  active && styles.chipBtnAmber,
                  pressed && styles.pressed,
                ]}>
                <Text style={[styles.chipBtnText, active && styles.chipBtnAmberText]}>
                  {value === 0 ? 'Todos ★' : `${value.toFixed(1)}+ ★`}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* Categorías */}
        {categories.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsScroll}>
            <Pressable
              onPress={() => {
                setOnlyAvailableTxt(false);
                setSelectedCategory('');
                void resetAndLoad(query, '');
              }}
              style={({ pressed }) => [
                styles.chipBtn,
                !selectedCategory && styles.chipBtnActive,
                pressed && styles.pressed,
              ]}>
              <Text style={[styles.chipBtnText, !selectedCategory && styles.textIndigo300]}>
                Todas
              </Text>
            </Pressable>
            {categories.map(([raw, labelEs]) => {
              const active = selectedCategory === raw;
              return (
                <Pressable
                  key={raw}
                  onPress={() => {
                    setOnlyAvailableTxt(false);
                    setSelectedCategory(raw);
                    void resetAndLoad(query, raw);
                  }}
                  style={({ pressed }) => [
                    styles.chipBtn,
                    active && styles.chipBtnActive,
                    pressed && styles.pressed,
                  ]}>
                  <Text style={[styles.chipBtnText, active && styles.textIndigo300]}>
                    {labelEs}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}
      </View>

      <Text style={styles.statusLine}>{statusText}</Text>
    </View>
  );

  const renderFooter = () => {
    if (onlyAvailableTxt) return <View style={styles.footerSpacer} />;
    const noMore = visibleBooks.length >= filteredBooks.length && !canFetchMore;
    return (
      <View style={styles.footerBox}>
        {isLoading ? <ActivityIndicator size="small" color={Palette.indigo400} /> : null}
        <Pressable
          disabled={isLoading || noMore}
          onPress={handleLoadMore}
          style={({ pressed }) => [
            styles.loadMoreBtn,
            (isLoading || noMore) && styles.disabledBtn,
            pressed && styles.pressed,
          ]}>
          <Text style={styles.loadMoreText}>
            {noMore ? 'No hay más resultados' : 'Cargar más libros'}
          </Text>
        </Pressable>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <FlatList
        data={visibleBooks}
        keyExtractor={(item, index) => `${item.id || item.title}-${index}`}
        ListHeaderComponent={renderHeader()}
        ListFooterComponent={renderFooter()}
        contentContainerStyle={styles.listContent}
        onEndReachedThreshold={0.4}
        onEndReached={handleLoadMore}
        ListEmptyComponent={
          isLoading ? undefined : (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>No se encontraron libros para mostrar.</Text>
            </View>
          )
        }
        renderItem={({ item: book, index }) => {
          const cardKey = `${book.id || book.title}-${index}`;
          const txtEntry = findTxtEntry(book);
          const aliasEntry = !txtEntry
            ? (findBookAliasEs(book.title, aliasesMap) as BookAliasEntry | null)
            : null;
          const progressKey = getBookProgressKey(book) as string;
          const rawProgress =
            savedProgressMap[progressKey] || (txtEntry?.id ? savedProgressMap[txtEntry.id] : null);
          const bookProgress = rawProgress ? computeProgressMetrics(rawProgress) : null;
          const isEverCompleted = Boolean(bookProgress?.isEverCompleted);
          const hasPartialProgress = Boolean(
            bookProgress && bookProgress.percent > 0 && !bookProgress.isCompletedNow
          );

          return (
            <Pressable
              onPress={() => handleOpenBook(book, txtEntry, aliasEntry)}
              style={({ pressed }) => [
                styles.bookCard,
                isEverCompleted && styles.bookCardGold,
                pressed && styles.pressed,
              ]}>
              {book.coverUrl ? (
                <Image
                  source={{ uri: book.coverUrl }}
                  style={[styles.cardCover, isEverCompleted && styles.cardCoverGold]}
                />
              ) : null}

              <View style={styles.cardBody}>
                <View style={styles.cardHeader}>
                  <Text
                    numberOfLines={2}
                    style={[styles.cardTitle, isEverCompleted && styles.textAmber200]}>
                    {book.title}
                  </Text>
                  <View style={styles.cardTopBadges}>
                    <Pressable
                      onPress={(e) => {
                        e.stopPropagation();
                        void handleCopyFormat(book, cardKey);
                      }}
                      style={({ pressed }) => [styles.formatBtn, pressed && styles.pressed]}>
                      <Text style={styles.formatBtnText}>
                        {copiedKey === cardKey ? '✓ Copiado' : 'Formato'}
                      </Text>
                    </Pressable>
                    <View style={[styles.langBadge, book.isEs && styles.langBadgeEs]}>
                      <Text style={[styles.langBadgeText, book.isEs && styles.textEmerald300]}>
                        {book.langLabel}
                      </Text>
                    </View>
                  </View>
                </View>

                <Text numberOfLines={1} style={styles.cardAuthor}>
                  {book.authors}
                </Text>

                {book.categories?.length > 0 ? (
                  <Text numberOfLines={1} style={styles.cardCategories}>
                    {book.categories.slice(0, 2).map((c) => translateCategoryToSpanish(c) as string).join(' • ')}
                  </Text>
                ) : null}

                {isEverCompleted ? (
                  <View style={styles.completedPill}>
                    <Text style={styles.completedPillText}>
                      ★{' '}
                      {bookProgress && bookProgress.completedCount > 0
                        ? formatCompletionLabel(bookProgress.completedCount)
                        : 'Completado'}
                    </Text>
                  </View>
                ) : null}

                <Text numberOfLines={3} style={styles.cardDesc}>
                  {book.description}
                </Text>

                {hasPartialProgress && bookProgress ? (
                  <View style={styles.partialProgressWrap}>
                    <View style={styles.partialProgressHeader}>
                      <Text style={styles.textEmerald300}>{bookProgress.percent}% completado</Text>
                      <Text style={styles.partialBlocks}>
                        {bookProgress.completedBlocks}/{bookProgress.totalSegments} bloques
                      </Text>
                    </View>
                    <View style={styles.partialBarTrack}>
                      <View
                        style={[
                          styles.partialBarFill,
                          { width: `${Math.min(100, Math.max(0, bookProgress.percent))}%` },
                        ]}
                      />
                    </View>
                  </View>
                ) : null}

                <View style={styles.cardFooter}>
                  <View style={styles.cardStats}>
                    <View style={styles.statPill}>
                      <Text style={styles.statPillText}>
                        {book.pages ? `${book.pages} págs.` : 'Págs. N/D'}
                      </Text>
                    </View>
                    <View style={styles.ratingPill}>
                      <Text style={styles.ratingPillText}>
                        {book.ratingNum !== null ? `★ ${book.ratingNum.toFixed(1)}` : '★ N/D'}
                      </Text>
                    </View>
                  </View>

                  {txtEntry ? (
                    <View style={[styles.actionTxtPill, isEverCompleted && styles.actionTxtPillGold]}>
                      <Text
                        style={[
                          styles.actionTxtText,
                          isEverCompleted && styles.textAmber200,
                        ]}>
                        ▶ Escuchar TXT
                      </Text>
                    </View>
                  ) : aliasEntry ? (
                    <Text style={styles.actionPdfText}>Buscar PDF</Text>
                  ) : (
                    <Text style={styles.actionAiText}>Buscar con IA</Text>
                  )}
                </View>
              </View>
            </Pressable>
          );
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: Palette.slate950,
  },
  listContent: {
    padding: 12,
    gap: 12,
    paddingBottom: 24,
  },
  headerBlock: {
    gap: 12,
    marginBottom: 4,
  },
  topIntro: {
    gap: 4,
  },
  eyebrow: {
    alignSelf: 'flex-start',
    color: Palette.indigo300,
    backgroundColor: 'rgba(99, 102, 241, 0.14)',
    borderColor: 'rgba(99, 102, 241, 0.3)',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
    overflow: 'hidden',
  },
  pageTitle: {
    color: Palette.white,
    fontSize: 21,
    fontWeight: '800',
  },
  pageSubtitle: {
    color: Palette.slate400,
    fontSize: 12,
    lineHeight: 17,
  },
  searchCard: {
    backgroundColor: Palette.slate900,
    borderWidth: 1,
    borderColor: Palette.slate800,
    borderRadius: 16,
    padding: 12,
    gap: 10,
  },
  searchTopRow: {
    flexDirection: 'row',
    gap: 8,
  },
  searchInput: {
    flex: 1,
    backgroundColor: Palette.slate950,
    borderWidth: 1,
    borderColor: Palette.slate700,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    color: Palette.slate100,
    fontSize: 14,
  },
  searchBtn: {
    paddingHorizontal: 18,
    borderRadius: 12,
    backgroundColor: Palette.indigo600,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBtnText: {
    color: Palette.white,
    fontSize: 14,
    fontWeight: '700',
  },
  filterActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chipsScroll: {
    gap: 8,
    paddingRight: 8,
  },
  chipBtn: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: Palette.slate950,
    borderWidth: 1,
    borderColor: Palette.slate700,
  },
  chipBtnActive: {
    backgroundColor: 'rgba(99, 102, 241, 0.2)',
    borderColor: 'rgba(99, 102, 241, 0.55)',
  },
  chipBtnIndigo: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(99, 102, 241, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(99, 102, 241, 0.38)',
  },
  chipBtnIndigoText: {
    color: Palette.indigo300,
    fontSize: 12,
    fontWeight: '700',
  },
  chipBtnEmerald: {
    backgroundColor: 'rgba(16, 185, 129, 0.18)',
    borderColor: 'rgba(16, 185, 129, 0.5)',
  },
  chipBtnEmeraldText: {
    color: Palette.emerald300,
  },
  chipBtnAmber: {
    backgroundColor: 'rgba(245, 158, 11, 0.18)',
    borderColor: 'rgba(251, 191, 36, 0.5)',
  },
  chipBtnAmberText: {
    color: Palette.amber300,
  },
  chipBtnText: {
    color: Palette.slate300,
    fontSize: 12,
    fontWeight: '600',
  },
  statusLine: {
    color: Palette.slate400,
    fontSize: 12,
  },
  bookCard: {
    flexDirection: 'row',
    backgroundColor: Palette.slate900,
    borderWidth: 1,
    borderColor: Palette.slate800,
    borderRadius: 16,
    overflow: 'hidden',
    minHeight: 150,
  },
  bookCardGold: {
    backgroundColor: 'rgba(69, 26, 3, 0.42)',
    borderColor: 'rgba(251, 191, 36, 0.65)',
  },
  cardCover: {
    width: 96,
    backgroundColor: Palette.slate800,
    borderRightWidth: 1,
    borderRightColor: Palette.slate800,
  },
  cardCoverGold: {
    borderRightColor: 'rgba(251, 191, 36, 0.45)',
  },
  cardBody: {
    flex: 1,
    padding: 12,
    gap: 6,
    justifyContent: 'space-between',
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTitle: {
    flex: 1,
    color: Palette.white,
    fontSize: 14,
    fontWeight: '700',
  },
  cardTopBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  formatBtn: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: Palette.slate950,
    borderWidth: 1,
    borderColor: Palette.slate700,
  },
  formatBtnText: {
    color: Palette.slate300,
    fontSize: 10,
    fontWeight: '600',
  },
  langBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: Palette.slate950,
    borderWidth: 1,
    borderColor: Palette.slate700,
  },
  langBadgeEs: {
    backgroundColor: 'rgba(16, 185, 129, 0.14)',
    borderColor: 'rgba(16, 185, 129, 0.35)',
  },
  langBadgeText: {
    color: Palette.slate300,
    fontSize: 10,
    fontWeight: '700',
  },
  cardAuthor: {
    color: Palette.indigo300,
    fontSize: 12,
    fontWeight: '600',
  },
  cardCategories: {
    color: Palette.slate400,
    fontSize: 11,
  },
  completedPill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: 'rgba(251, 191, 36, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(252, 211, 77, 0.6)',
  },
  completedPillText: {
    color: Palette.amber200,
    fontSize: 10,
    fontWeight: '700',
  },
  cardDesc: {
    color: Palette.slate400,
    fontSize: 12,
    lineHeight: 16,
  },
  partialProgressWrap: {
    gap: 4,
  },
  partialProgressHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    fontSize: 11,
  },
  partialBlocks: {
    color: Palette.slate400,
    fontSize: 11,
  },
  partialBarTrack: {
    width: '100%',
    height: 6,
    borderRadius: 999,
    backgroundColor: Palette.slate800,
    overflow: 'hidden',
  },
  partialBarFill: {
    height: '100%',
    backgroundColor: Palette.emerald500,
  },
  cardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: Palette.slate800,
  },
  cardStats: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: Palette.slate950,
    borderWidth: 1,
    borderColor: Palette.slate800,
  },
  statPillText: {
    color: Palette.slate300,
    fontSize: 10,
  },
  ratingPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: 'rgba(245, 158, 11, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.28)',
  },
  ratingPillText: {
    color: Palette.amber300,
    fontSize: 10,
    fontWeight: '700',
  },
  actionTxtPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 7,
    backgroundColor: 'rgba(5, 150, 105, 0.22)',
    borderWidth: 1,
    borderColor: 'rgba(16, 185, 129, 0.45)',
  },
  actionTxtPillGold: {
    backgroundColor: 'rgba(245, 158, 11, 0.22)',
    borderColor: 'rgba(251, 191, 36, 0.5)',
  },
  actionTxtText: {
    color: Palette.emerald300,
    fontSize: 11,
    fontWeight: '700',
  },
  actionPdfText: {
    color: Palette.sky300,
    fontSize: 11,
    fontWeight: '700',
  },
  actionAiText: {
    color: Palette.indigo300,
    fontSize: 11,
    fontWeight: '700',
  },
  emptyCard: {
    backgroundColor: Palette.slate900,
    borderWidth: 1,
    borderColor: Palette.slate800,
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
  },
  emptyText: {
    color: Palette.slate400,
    fontSize: 13,
  },
  footerBox: {
    paddingTop: 6,
    alignItems: 'center',
    gap: 10,
  },
  footerSpacer: {
    height: 12,
  },
  loadMoreBtn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: Palette.slate800,
    borderWidth: 1,
    borderColor: Palette.slate700,
  },
  loadMoreText: {
    color: Palette.slate200,
    fontSize: 13,
    fontWeight: '700',
  },
  disabledBtn: {
    opacity: 0.45,
  },
  textAmber200: { color: Palette.amber200 },
  textIndigo300: { color: Palette.indigo300 },
  textEmerald300: { color: Palette.emerald300 },
  pressed: {
    opacity: 0.78,
  },
});
