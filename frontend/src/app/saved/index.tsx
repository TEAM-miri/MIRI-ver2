// "내 단어장": the user's saved word lists, newest first, by when they were saved. Tap one to reopen it.

import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { listSavedVocab, type SavedListRow } from '@/api/saved';
import { Button } from '@/components/Button';
import { formatDateTime } from '@/format-date';
import { useStrings } from '@/language';
import { hairline, minTouchSize, screenPadding, spacing, text, useColors, type Palette } from '@/theme';

type State = { step: 'loading' } | { step: 'failed'; message: string } | { step: 'done'; lists: SavedListRow[] };

export default function SavedListsScreen() {
  const strings = useStrings();
  const colors = useColors();
  const styles = createStyles(colors);
  const [state, setState] = useState<State>({ step: 'loading' });
  const controller = useRef<AbortController | null>(null);

  // Starts a load, cancelling one still running.
  const load = useCallback(() => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    listSavedVocab(current.signal).then((result) => {
      if (result.ok) setState({ step: 'done', lists: result.data });
      else if (result.error.kind !== 'cancelled') setState({ step: 'failed', message: result.error.message });
    });
  }, []);

  // Loads every time the screen comes into view, so a list deleted on the next screen
  // is gone on return. The old list stays visible while the new one loads.
  // Leaving the screen aborts the request (the cleanup).
  useFocusEffect(
    useCallback(() => {
      load();
      return () => controller.current?.abort();
    }, [load]),
  );

  if (state.step === 'loading') {
    return (
      <SafeAreaView style={[styles.screen, styles.center]} edges={['bottom']}>
        <ActivityIndicator size="large" color={colors.accent} />
      </SafeAreaView>
    );
  }

  if (state.step === 'failed') {
    return (
      <SafeAreaView style={[styles.screen, styles.center]} edges={['bottom']}>
        <Text style={styles.message}>{state.message}</Text>
        <Button
          label={strings.errors.retry}
          onPress={() => {
            setState({ step: 'loading' });
            load();
          }}
          variant="text"
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <FlatList
        data={state.lists}
        keyExtractor={(list) => list.id}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            onPress={() =>
              router.push({
                pathname: '/saved/[id]',
                params: { id: item.id, pageId: item.pageId, savedAt: item.savedAt },
              })
            }
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
            <Text style={styles.date}>{formatDateTime(item.savedAt)}</Text>
            <Text style={styles.chevron}>›</Text>
          </Pressable>
        )}
        ItemSeparatorComponent={() => <View style={styles.divider} />}
        ListEmptyComponent={<Text style={styles.message}>{strings.saved.empty}</Text>}
      />
    </SafeAreaView>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    center: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: screenPadding, gap: spacing.sm },
    message: { ...text.body, color: c.textSecondary, textAlign: 'center', padding: screenPadding },
    row: {
      minHeight: minTouchSize + 24,
      paddingHorizontal: screenPadding,
      paddingVertical: spacing.md,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    pressed: { opacity: 0.6 },
    date: { ...text.body, flex: 1, fontWeight: '600', color: c.text },
    chevron: { ...text.word, color: c.textSecondary },
    divider: { height: hairline, backgroundColor: c.divider, marginLeft: screenPadding },
  });
}
