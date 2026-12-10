// "본문 확인": before a word list is saved, the user checks that the text read from the photo
// matches the page. The DB stores it as confirmed_text, the text the user confirmed.
// Check only: to fix the text the user takes a new photo (editing would need the backend
// to make the word list again from the corrected text).

import { Image, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useStrings } from '@/language';
import { radius, screenPadding, spacing, text, useColors, type Palette } from '@/theme';

import { Button } from './Button';

type Props = {
  visible: boolean;
  pageText: string;
  photoUri: string | null;
  onConfirm: () => void;
  onRetake: () => void;
  onCancel: () => void;
};

export function ConfirmTextModal({ visible, pageText, photoUri, onConfirm, onRetake, onCancel }: Props) {
  const strings = useStrings();
  const styles = createStyles(useColors());

  return (
    // onRequestClose: Android's back button counts as "취소".
    <Modal visible={visible} animationType="slide" onRequestClose={onCancel}>
      <SafeAreaView style={styles.screen}>
        <View style={styles.header}>
          <Text style={styles.title}>{strings.confirm.title}</Text>
          <Text style={styles.instruction}>{strings.confirm.instruction}</Text>
        </View>

        <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
          {photoUri ? (
            <Image
              source={{ uri: photoUri }}
              style={styles.photo}
              resizeMode="contain"
              accessibilityLabel={strings.confirm.photoLabel}
            />
          ) : null}
          {/* selectable lets the user copy the text. */}
          <Text selectable style={styles.pageText}>
            {pageText}
          </Text>
        </ScrollView>

        <View style={styles.footer}>
          <Button label={strings.confirm.confirm} onPress={onConfirm} />
          <Button label={strings.confirm.retake} onPress={onRetake} variant="secondary" />
          <Button label={strings.confirm.cancel} onPress={onCancel} variant="text" />
        </View>
      </SafeAreaView>
    </Modal>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    header: { paddingHorizontal: screenPadding, paddingTop: spacing.md, gap: spacing.xs },
    title: { ...text.word, color: c.text },
    instruction: { ...text.body, color: c.textSecondary },
    body: { flex: 1 },
    bodyContent: { padding: screenPadding, gap: spacing.md },
    photo: { width: '100%', height: 220, borderRadius: radius.md },
    pageText: { ...text.body, color: c.text },
    footer: { paddingHorizontal: screenPadding, paddingBottom: spacing.md, gap: spacing.sm },
  });
}
