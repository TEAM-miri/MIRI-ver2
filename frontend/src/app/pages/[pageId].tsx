// One stored page's text, opened by its ID from a word (FE-03) or from a source of an answer
// (FE-04). Shows exactly the version it came from, and highlights it when its place is certain.

import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, type ComponentRef } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { pageKey, paragraphsKey } from '@/api/book-keys';
import { getPage, getParagraphs } from '@/api/pages';
import { findParagraph, findWord, toParagraphs } from '@/api/page-text';
import { Banner } from '@/components/status/Banner';
import { StatusView, type Status } from '@/components/status/StatusView';
import { useStrings } from '@/language';
import { screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useResource } from '@/use-resource';

type Params = {
  pageId: string;
  // The word to highlight: its position when the server sent one, and its sentence.
  offset?: string;
  word?: string;
  sentence?: string;
  // The paragraph to highlight (a source of an answer), by its ID.
  paragraph?: string;
};

export default function PageScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const { pageId, offset, word, sentence, paragraph: paragraphId } = useLocalSearchParams<Params>();
  const load = useCallback((signal: AbortSignal) => getPage(pageId, signal), [pageId]);
  const { data: page, error, reload } = useResource(pageKey(pageId), load);
  const loadParagraphs = useCallback((signal: AbortSignal) => getParagraphs(pageId, signal), [pageId]);
  const paragraphs = useResource(paragraphId ? paragraphsKey(pageId) : null, loadParagraphs);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  // Scrolls to the word once; after that the user decides.
  const scrolled = useRef(false);

  if (!page) {
    const status: Status = !error
      ? { kind: 'loading' }
      : error.kind === 'auth'
        ? { kind: 'session_expired', message: error.message, onRetry: reload }
        : error.kind === 'notFound' // asking again can't bring it back
          ? { kind: 'failed', message: error.message }
          : { kind: 'failed', message: error.message, onRetry: reload };
    return (
      <SafeAreaView style={styles.screen} edges={['bottom']}>
        <StatusView status={status} />
      </SafeAreaView>
    );
  }

  // Wait for the paragraphs, so the page opens at the right place.
  if (paragraphId && !paragraphs.data && !paragraphs.error) {
    return (
      <SafeAreaView style={styles.screen} edges={['bottom']}>
        <StatusView status={{ kind: 'loading' }} />
      </SafeAreaView>
    );
  }

  const range = paragraphId
    ? paragraphs.data && findParagraph(page.text, paragraphs.data, paragraphId)
    : findWord(page.text, {
        offset: offset === undefined ? undefined : Number(offset),
        surfaceForm: word,
        sentence,
      });
  const title =
    page.bookTitle && page.pageNumber !== undefined
      ? strings.results.page(page.bookTitle, page.pageNumber)
      : strings.page.title;

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <Stack.Screen options={{ title }} />
      <ScrollView ref={scroll} contentContainerStyle={styles.content}>
        {page.isLatest ? null : <Banner message={strings.page.older} />}
        {!range && paragraphId ? (
          <Banner
            tone="info"
            message={strings.page.paragraphUnknown}
            action={paragraphs.error ? { label: strings.errors.retry, onPress: paragraphs.reload } : undefined}
          />
        ) : null}
        {!range && (word || sentence) ? <Banner tone="info" message={strings.page.placeUnknown} /> : null}
        {toParagraphs(page.text, range).map((paragraph, index) => (
          <View
            key={index}
            onLayout={
              paragraph.highlight === ''
                ? undefined
                : ({ nativeEvent }) => {
                    if (scrolled.current) return;
                    scrolled.current = true;
                    scroll.current?.scrollTo({ y: Math.max(0, nativeEvent.layout.y - spacing.xl), animated: false });
                  }
            }>
            <Text selectable style={styles.text}>
              {paragraph.before}
              {paragraph.highlight === '' ? null : <Text style={styles.highlight}>{paragraph.highlight}</Text>}
              {paragraph.after}
            </Text>
          </View>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    content: { padding: screenPadding, gap: spacing.md },
    text: { ...text.body, lineHeight: 26, color: c.text },
    highlight: { backgroundColor: c.accentSoft, color: c.accent, fontWeight: '600' },
  });
}
