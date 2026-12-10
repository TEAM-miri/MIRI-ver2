// "원문 확인·수정" (FE-02, v1): compare the text read from the photo with the photo and correct
// it. Optional: opened from the results. Saving a correction makes the current word list and
// summary outdated, which the results screen then shows.

import { Redirect, router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { updatePageText } from '@/api/books';
import { MAX_TEXT_LENGTH, textProblem } from '@/api/books-data';
import type { ApiError } from '@/api/envelope';
import { pageIndexer } from '@/api/page-indexer';
import { Button } from '@/components/Button';
import { Banner } from '@/components/status/Banner';
import { REANALYZE_READY } from '@/config';
import { useStrings } from '@/language';
import { useScan } from '@/scan-context';
import { radius, screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useLeaveWarning } from '@/use-leave-warning';

type SaveState = { step: 'idle' } | { step: 'saving' } | { step: 'failed'; error: ApiError };

export default function ReviewScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const { result, edited, photoUri, draftText, setDraftText, setEdited } = useScan();
  const [save, setSave] = useState<SaveState>({ step: 'idle' });
  const controller = useRef<AbortController | null>(null);

  // Stop a running save when the user leaves the screen. The draft stays.
  useEffect(() => () => controller.current?.abort(), []);
  // Going Home closes the results, too, so the corrections couldn't be reached any more.
  const unsaved = draftText !== null && draftText.trim() !== (edited?.text ?? result?.extractedText ?? '').trim();
  useLeaveWarning(unsaved ? strings.goHome.losesCorrections : null);

  const page = result?.bookPage;
  const language = result?.language;
  // Can happen if the app reloaded and lost its state: start over.
  if (!result || !page || !language) return <Redirect href="/" />;

  const stored = edited?.text ?? result.extractedText;
  const shown = draftText ?? stored;
  const changed = shown.trim() !== stored.trim();
  const problem = changed ? textProblem(shown) : undefined;
  const saving = save.step === 'saving';

  function change(next: string) {
    setDraftText(next);
    if (save.step === 'failed') setSave({ step: 'idle' });
  }

  async function onSave() {
    if (!result || !page || !language || !changed || problem || saving) return; // also a second tap
    const newText = shown.trim();
    const current = new AbortController();
    controller.current = current;
    setSave({ step: 'saving' });
    const answer = await updatePageText(
      { bookId: page.bookId, pageNumber: page.pageNumber, language, ocrText: result.extractedText, text: newText },
      current.signal,
    );
    if (current.signal.aborted) return;
    if (answer.ok) {
      // Questions must be answered from the corrected text.
      pageIndexer.drop([edited?.pageId ?? page.pageId].filter((old) => old !== answer.data.pageId));
      pageIndexer.enqueue({ bookId: page.bookId, pageId: answer.data.pageId });
      setEdited({ pageId: answer.data.pageId, version: answer.data.version, text: newText });
      setDraftText(null);
      router.back();
    } else {
      setSave({ step: 'failed', error: answer.error }); // the corrections stay as the user left them
    }
  }

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets>
        <Text style={styles.instruction}>{strings.review.instruction}</Text>
        {photoUri ? (
          <Image
            source={{ uri: photoUri }}
            style={styles.photo}
            resizeMode="contain"
            accessibilityLabel={strings.confirm.photoLabel}
          />
        ) : null}
        <TextInput
          value={shown}
          onChangeText={change}
          editable={!saving}
          multiline
          // The screen scrolls, not the box: the whole text stays visible while comparing.
          scrollEnabled={false}
          autoCorrect={false}
          autoCapitalize="none"
          accessibilityLabel={strings.review.textLabel}
          style={styles.input}
        />
      </ScrollView>

      <View style={styles.footer}>
        {changed ? (
          <Banner message={REANALYZE_READY ? strings.review.needsReanalysis : strings.review.needsReanalysisLater} />
        ) : null}
        {problem ? (
          <Text style={styles.error} accessibilityRole="alert">
            {problem === 'empty' ? strings.review.empty : strings.review.tooLong(MAX_TEXT_LENGTH)}
          </Text>
        ) : null}
        {save.step === 'failed' ? <Banner message={`${save.error.message} ${strings.review.keptText}`} /> : null}
        <Button
          label={saving ? strings.review.saving : save.step === 'failed' ? strings.errors.retry : strings.review.save}
          onPress={onSave}
          disabled={!changed || problem !== undefined || saving}
        />
        {changed && !saving ? (
          <Button
            label={strings.review.revert}
            onPress={() => {
              setDraftText(null);
              setSave({ step: 'idle' });
            }}
            variant="text"
          />
        ) : null}
      </View>
    </SafeAreaView>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    content: { padding: screenPadding, gap: spacing.md },
    instruction: { ...text.body, color: c.textSecondary },
    photo: { width: '100%', height: 220, borderRadius: radius.md, backgroundColor: c.surface },
    input: {
      ...text.body,
      color: c.text,
      minHeight: 200,
      padding: spacing.md,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: c.divider,
      textAlignVertical: 'top',
    },
    footer: { paddingHorizontal: screenPadding, paddingTop: spacing.sm, paddingBottom: spacing.md, gap: spacing.sm },
    error: { ...text.caption, color: c.accent, fontWeight: '600' },
  });
}
