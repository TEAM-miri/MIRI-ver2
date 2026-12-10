// "내 책" (FE-07): the user's books, newest first. Tap one for its pages.

import { router } from 'expo-router';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BOOKS_KEY } from '@/api/book-keys';
import { listBooks } from '@/api/books';
import { Banner } from '@/components/status/Banner';
import { StatusView } from '@/components/status/StatusView';
import { useStrings } from '@/language';
import { hairline, minTouchSize, screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useReloadOnFocus } from '@/use-reload-on-focus';
import { useResource } from '@/use-resource';
import { useTapLock } from '@/use-tap-lock';

export default function BooksScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const once = useTapLock();
  const { data: books, error, reload } = useResource(BOOKS_KEY, listBooks);
  useReloadOnFocus(reload);

  if (!books) {
    return (
      <SafeAreaView style={styles.screen} edges={['bottom']}>
        <StatusView
          status={
            !error
              ? { kind: 'loading' }
              : error.kind === 'auth'
                ? { kind: 'session_expired', message: error.message, onRetry: reload }
                : { kind: 'failed', message: error.message, onRetry: reload }
          }
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <FlatList
        data={books}
        keyExtractor={(book) => book.id}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          // The list below is the last one that loaded.
          error ? (
            <View style={styles.banner}>
              <Banner message={error.message} action={{ label: strings.errors.retry, onPress: reload }} />
            </View>
          ) : undefined
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            onPress={() =>
              once(() => router.push({ pathname: '/books/[bookId]', params: { bookId: item.id, title: item.title } }))
            }
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
            <Text style={styles.title}>{item.title}</Text>
            <Text style={styles.chevron}>›</Text>
          </Pressable>
        )}
        ItemSeparatorComponent={() => <View style={styles.divider} />}
        ListEmptyComponent={<StatusView status={{ kind: 'empty', message: strings.books.empty }} />}
      />
    </SafeAreaView>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    list: { flexGrow: 1 },
    banner: { padding: screenPadding },
    row: {
      minHeight: minTouchSize + 16,
      paddingHorizontal: screenPadding,
      paddingVertical: spacing.md,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    pressed: { opacity: 0.6 },
    title: { ...text.body, fontWeight: '600', color: c.text, flex: 1 },
    chevron: { ...text.word, color: c.textSecondary },
    divider: { height: hairline, backgroundColor: c.divider, marginLeft: screenPadding },
  });
}
