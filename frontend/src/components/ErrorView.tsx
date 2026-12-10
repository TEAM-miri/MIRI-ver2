import { StyleSheet, Text, View } from 'react-native';

import { useStrings } from '@/language';
import { screenPadding, spacing, text, useColors, type Palette } from '@/theme';

import { Button } from './Button';

type Props = {
  message: string;
  onRetry: () => void;
  onChooseAnother: () => void;
  // Instead of "다른 사진 선택".
  chooseAnotherLabel?: string;
  // Set when only a new photo can help: shows "다시 촬영" instead of "다시 시도".
  onRetake?: () => void;
  // Set when the chosen book is gone: shows "다른 책 고르기" instead of "다시 시도".
  onChooseBook?: () => void;
};

// Friendly error message with "다시 시도" (or "다시 촬영") and "다른 사진 선택" buttons.
export function ErrorView({ message, onRetry, onChooseAnother, chooseAnotherLabel, onRetake, onChooseBook }: Props) {
  const strings = useStrings();
  const styles = createStyles(useColors());

  return (
    <View style={styles.container}>
      <View style={styles.messageBlock}>
        <Text style={styles.title}>{strings.errors.title}</Text>
        <Text style={styles.message}>{message}</Text>
      </View>
      <View style={styles.buttons}>
        {onRetake ? (
          <Button label={strings.errors.retake} onPress={onRetake} />
        ) : onChooseBook ? (
          <Button label={strings.errors.chooseBook} onPress={onChooseBook} />
        ) : (
          <Button label={strings.errors.retry} onPress={onRetry} />
        )}
        <Button label={chooseAnotherLabel ?? strings.errors.choosePhoto} onPress={onChooseAnother} variant="secondary" />
      </View>
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    container: { flex: 1, paddingHorizontal: screenPadding, paddingBottom: spacing.md },
    messageBlock: { flex: 1, justifyContent: 'center', gap: spacing.sm },
    title: { ...text.word, color: c.text },
    message: { ...text.body, color: c.textSecondary },
    buttons: { gap: spacing.sm },
  });
}
