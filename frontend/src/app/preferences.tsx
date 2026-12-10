// Learning settings (FE-01): the language being studied, the meaning language, the level and
// the target word count. No login screen: the app uses an anonymous sign-in, so an expired
// session shows "sign-in needs checking" with a retry instead.
//
// Rules (spec §5): invalid values can't be saved; "saved" only after the server confirms;
// a failed save keeps the user's choices; values are never made up (defaults are labelled).

import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { ApiError } from '@/api/envelope';
import { invalidFields, sameSettings, type LearningSettings, type SettingsField } from '@/api/settings-data';
import { Button } from '@/components/Button';
import { LanguageChips } from '@/components/form/LanguageChips';
import { Segmented } from '@/components/form/Segmented';
import { Stepper } from '@/components/form/Stepper';
import { Banner } from '@/components/status/Banner';
import { StatusView } from '@/components/status/StatusView';
import { LEVELS, MAX_WORD_COUNT, MIN_WORD_COUNT } from '@/constants';
import { useStrings } from '@/language';
import { useLearningSettings } from '@/settings-context';
import { screenPadding, spacing, text, useColors, type Palette } from '@/theme';

type SaveState = { step: 'idle' } | { step: 'saving' } | { step: 'saved' } | { step: 'failed'; error: ApiError };

export default function PreferencesScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const learning = useLearningSettings();
  const { reload } = learning;
  // The user's edits. null = nothing changed: show the saved values as they arrive.
  const [draft, setDraft] = useState<LearningSettings | null>(null);
  const [save, setSave] = useState<SaveState>({ step: 'idle' });
  const controller = useRef<AbortController | null>(null);

  // Fresh values from the server each time the screen opens.
  useFocusEffect(useCallback(() => reload(), [reload]));
  // Stop a running save when the user leaves the screen.
  useEffect(() => () => controller.current?.abort(), []);

  const shown = draft ?? learning.settings;
  const invalid = invalidFields(shown);
  // Unchanged values that the server already has don't need saving. Defaults or the phone's
  // copy can be saved as they are.
  const unchanged = learning.source === 'server' && sameSettings(shown, learning.settings);
  const canSave = invalid.length === 0 && !unchanged && save.step !== 'saving';

  function change(next: Partial<LearningSettings>) {
    setDraft({ ...shown, ...next });
    if (save.step === 'saved' || save.step === 'failed') setSave({ step: 'idle' });
  }

  async function onSave() {
    if (!canSave) return; // also stops a second tap while saving
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setSave({ step: 'saving' });
    const result = await learning.save(shown, current.signal);
    if (current.signal.aborted) return;
    if (result.ok) {
      setDraft(null); // show what the server stored
      setSave({ step: 'saved' });
    } else if (result.error.kind !== 'cancelled') {
      setSave({ step: 'failed', error: result.error }); // the draft stays as the user left it
    } else {
      setSave({ step: 'idle' });
    }
  }

  // Nothing to show yet: never present the app's defaults as the user's settings.
  if (learning.source === 'default' && learning.loading && !learning.loadError) {
    return (
      <SafeAreaView style={styles.screen} edges={['bottom']}>
        <StatusView status={{ kind: 'loading' }} />
      </SafeAreaView>
    );
  }
  if (learning.source === 'default' && learning.loadError) {
    const error = learning.loadError;
    return (
      <SafeAreaView style={styles.screen} edges={['bottom']}>
        <StatusView
          status={
            error.kind === 'auth'
              ? { kind: 'session_expired', message: error.message, onRetry: reload }
              : { kind: 'failed', message: `${strings.prefs.loadFailed} ${error.message}`, onRetry: reload }
          }
        />
      </SafeAreaView>
    );
  }

  const fieldError = (field: SettingsField): string | null => {
    if (!invalid.includes(field)) return null;
    if (field === 'level') return strings.prefs.invalidLevel;
    if (field === 'targetWordCount') return strings.prefs.invalidWordCount(MIN_WORD_COUNT, MAX_WORD_COUNT);
    return strings.prefs.invalidLanguage;
  };

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {learning.loadError ? (
          <Banner
            tone={learning.loadError.kind === 'auth' ? 'warning' : 'info'}
            message={learning.loadError.kind === 'auth' ? learning.loadError.message : strings.prefs.showingDevice}
            action={{ label: strings.errors.retry, onPress: reload, disabled: learning.loading }}
          />
        ) : learning.source === 'default' ? (
          <Banner tone="info" message={strings.prefs.showingDefaults} />
        ) : null}

        <Field label={strings.prefs.studyLanguage} hint={strings.prefs.studyLanguageHint} error={fieldError('studyLanguage')}>
          <LanguageChips
            value={shown.studyLanguage}
            onChange={(studyLanguage) => change({ studyLanguage })}
            accessibilityLabel={strings.prefs.studyLanguage}
          />
        </Field>

        <Field label={strings.prefs.meaningLanguage} hint={strings.prefs.meaningLanguageHint} error={fieldError('meaningLanguage')}>
          <LanguageChips
            value={shown.meaningLanguage}
            onChange={(meaningLanguage) => change({ meaningLanguage })}
            accessibilityLabel={strings.prefs.meaningLanguage}
          />
        </Field>

        <Field label={strings.prefs.level} error={fieldError('level')}>
          <Segmented
            options={LEVELS}
            value={shown.level}
            labelOf={(level) => strings.levels[level]}
            onChange={(level) => change({ level })}
            accessibilityLabel={strings.prefs.level}
          />
        </Field>

        <Field
          label={strings.prefs.wordCount}
          hint={strings.settings.wordCountRange(MIN_WORD_COUNT, MAX_WORD_COUNT)}
          error={fieldError('targetWordCount')}>
          <Stepper
            value={shown.targetWordCount}
            min={MIN_WORD_COUNT}
            max={MAX_WORD_COUNT}
            onChange={(targetWordCount) => change({ targetWordCount })}
            format={strings.settings.wordCountValue}
            decreaseLabel={strings.settings.decrease}
            increaseLabel={strings.settings.increase}
          />
        </Field>
      </ScrollView>

      <View style={styles.footer}>
        {save.step === 'failed' ? (
          <Banner
            message={`${save.error.message} ${strings.prefs.keptChoices}`}
            // Sending the same values again can't fix a refusal (422); everything else can.
            action={save.error.kind === 'invalid' ? undefined : { label: strings.errors.retry, onPress: onSave }}
          />
        ) : null}
        {invalid.length > 0 ? <Text style={styles.note}>{strings.prefs.cannotSave}</Text> : null}
        {save.step === 'saved' ? (
          <Text style={styles.note} aria-live="polite">
            {strings.prefs.saved}
          </Text>
        ) : null}
        <Button
          label={save.step === 'saving' ? strings.prefs.saving : strings.prefs.save}
          onPress={onSave}
          disabled={!canSave}
        />
      </View>
    </SafeAreaView>
  );
}

function Field(props: { label: string; hint?: string; error: string | null; children: React.ReactNode }) {
  const styles = createStyles(useColors());
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{props.label}</Text>
      {props.children}
      {props.hint ? <Text style={styles.hint}>{props.hint}</Text> : null}
      {props.error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {props.error}
        </Text>
      ) : null}
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    content: { padding: screenPadding, gap: spacing.lg },
    field: { gap: spacing.sm },
    label: { ...text.sectionLabel, color: c.textSecondary },
    hint: { ...text.caption, color: c.textSecondary },
    error: { ...text.caption, color: c.accent, fontWeight: '600' },
    footer: { paddingHorizontal: screenPadding, paddingTop: spacing.sm, paddingBottom: spacing.md, gap: spacing.sm },
    note: { ...text.body, color: c.textSecondary, textAlign: 'center' },
  });
}
