// Home / Capture screen: take a photo or pick one from the gallery.

import * as ImagePicker from 'expo-image-picker';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { API_V1, LEARNING_READY, USE_MOCK } from '@/config';
import { Button } from '@/components/Button';
import { LanguageChips } from '@/components/form/LanguageChips';
import { JobBanner } from '@/components/JobBanner';
import { MockPanel } from '@/components/MockPanel';
import { APP_NAME } from '@/constants';
import { useLanguage, useStrings } from '@/language';
import { useScan } from '@/scan-context';
import { minTouchSize, screenPadding, spacing, text, useColors, type Palette } from '@/theme';

// A message shown under the buttons when something went wrong.
// `showSettingsLink` is true when the user must change the permission in the phone's Settings app.
type Notice = { message: string; showSettingsLink: boolean };

export default function HomeScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const { startScan } = useScan();
  const [notice, setNotice] = useState<Notice | null>(null);
  // "다시 촬영" on the error screen comes back here with ?open=camera.
  const { open } = useLocalSearchParams<{ open?: string }>();
  const openingCamera = useRef(false);

  useEffect(() => {
    if (open !== 'camera') {
      openingCamera.current = false;
      return;
    }
    if (openingCamera.current) return; // already handled for this visit
    openingCamera.current = true;
    router.setParams({ open: undefined });
    // Browsers only open the camera/file picker from a tap, so on the web the user taps 카메라.
    if (Platform.OS !== 'web') pickPhoto('camera');
    // pickPhoto is recreated every render; the ref above makes this run once per request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function pickPhoto(source: 'camera' | 'gallery') {
    setNotice(null);

    // 1. Ask for permission. If it was already given, this returns right away without a popup.
    const permission =
      source === 'camera'
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setNotice({
        message: source === 'camera' ? strings.home.cameraDenied : strings.home.galleryDenied,
        // canAskAgain = false means the phone won't show the popup again: only Settings can fix it.
        showSettingsLink: !permission.canAskAgain,
      });
      return;
    }

    // 2. Open the camera or the gallery.
    try {
      // quality 1: keep full quality here, scan.ts compresses the photo before uploading.
      const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 1 };
      const result =
        source === 'camera'
          ? await ImagePicker.launchCameraAsync(options)
          : await ImagePicker.launchImageLibraryAsync(options);
      if (result.canceled) return; // the user closed the picker: not an error

      // 3. Remember the photo and go on to cropping it (optional).
      startScan(result.assets[0].uri);
      router.push('/crop');
    } catch {
      setNotice({ message: strings.home.pickerFailed, showSettingsLink: false });
    }
  }

  return (
    <SafeAreaView style={styles.screen}>
      {/* Scrolls when the content doesn't fit (small phones, or the open mock panel). */}
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.topRow}>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/preferences')}
            style={({ pressed }) => [styles.topLink, pressed && styles.pressed]}>
            <Text style={styles.topLinkText}>{strings.prefs.open}</Text>
          </Pressable>
          <LanguagePicker />
        </View>

        <View style={styles.intro}>
          <Text style={styles.title}>{APP_NAME}</Text>
          <Text style={styles.tip}>{strings.home.tip}</Text>
        </View>

        <View style={styles.actions}>
          {USE_MOCK ? <MockPanel /> : null}
          <JobBanner />

          {notice ? (
            <View style={styles.notice}>
              <Text style={styles.noticeText}>{notice.message}</Text>
              {notice.showSettingsLink ? (
                <Button label={strings.home.openSettings} onPress={() => Linking.openSettings()} variant="text" />
              ) : null}
            </View>
          ) : null}

          <Button label={strings.home.camera} onPress={() => pickPhoto('camera')} />
          <Button label={strings.home.gallery} onPress={() => pickPhoto('gallery')} variant="secondary" />
          <View style={styles.links}>
            {LEARNING_READY ? (
              <HomeLink label={strings.study.title} onPress={() => router.push('/study')} />
            ) : null}
            {API_V1 ? (
              <HomeLink label={strings.books.title} onPress={() => router.push('/books')} />
            ) : null}
            <HomeLink label={strings.home.savedLists} onPress={() => router.push('/saved')} />
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

// One of the links under the buttons. They stay on one line in every language: on a narrow
// phone, or with a large system font, the text gets smaller instead of wrapping.
function HomeLink({ label, onPress }: { label: string; onPress: () => void }) {
  const styles = createStyles(useColors());
  return (
    <Pressable
      accessibilityRole="button"
      // Easier to tap without moving the texts apart unevenly.
      hitSlop={{ left: spacing.sm, right: spacing.sm }}
      onPress={onPress}
      style={({ pressed }) => [styles.link, pressed && styles.pressed]}>
      <Text style={styles.linkText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
        {label}
      </Text>
    </Pressable>
  );
}

// 한국어 / English / 日本語: changes the whole app, and the language of the meanings and summary.
// Each name is written in its own language, so it can be found whatever the app is set to.
function LanguagePicker() {
  const { language, strings, setLanguage } = useLanguage();
  return <LanguageChips value={language} onChange={setLanguage} accessibilityLabel={strings.home.language} align="end" />;
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    scroll: { flexGrow: 1, paddingHorizontal: screenPadding },
    // Grows to center the title when there's room, but never shrinks under its own text.
    intro: { flexGrow: 1, justifyContent: 'center', gap: spacing.sm, paddingVertical: spacing.xl },
    title: { ...text.title, color: c.text },
    tip: { ...text.caption, color: c.textSecondary },
    actions: { gap: spacing.sm, paddingBottom: spacing.md },
    // Equal gaps between the links and at both ends, whatever the length of the texts.
    links: { flexDirection: 'row', justifyContent: 'space-evenly' },
    link: { flexShrink: 1, minHeight: minTouchSize, justifyContent: 'center' },
    linkText: { ...text.button, fontWeight: '400', color: c.accent },
    notice: { paddingBottom: spacing.sm },
    noticeText: { ...text.body, color: c.text },
    topRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: spacing.xs,
      paddingTop: spacing.sm,
    },
    topLink: { minHeight: minTouchSize, justifyContent: 'center' },
    topLinkText: { ...text.body, color: c.accent },
    pressed: { opacity: 0.6 },
  });
}
