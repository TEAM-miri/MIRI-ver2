// Crop (optional), right after taking or picking a photo: keep only the page. Starts with the
// whole photo, so going on without touching anything uses it as it is.

import { Redirect, router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { CropFrame } from '@/components/CropFrame';
import { Banner } from '@/components/status/Banner';
import { StatusView } from '@/components/status/StatusView';
import { API_V1 } from '@/config';
import { FULL, isFull, type Rect, type Size } from '@/crop-geometry';
import { useStrings } from '@/language';
import { cropPhoto, openPhoto } from '@/photo';
import { useScan } from '@/scan-context';
import { screenPadding, spacing, text, useColors, type Palette } from '@/theme';
import { useTapLock } from '@/use-tap-lock';

type Opened = { uri: string; previewUri: string; size: Size };

export default function CropScreen() {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const { originalUri, setPhoto } = useScan();
  const once = useTapLock();
  const [opened, setOpened] = useState<Opened | null>(null);
  // The photo that couldn't be opened for cropping; it can still be used as it is.
  const [failedUri, setFailedUri] = useState<string | null>(null);
  // Kept when the user comes back here, to adjust it.
  const [rect, setRect] = useState<Rect>(FULL);
  const [working, setWorking] = useState(false);
  const [cropFailed, setCropFailed] = useState(false);

  // Left while cropping: don't jump to the next screen afterwards.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  useEffect(() => {
    if (!originalUri) return;
    let left = false;
    openPhoto(originalUri).then(
      (photo) => {
        if (left) return;
        setOpened({ uri: originalUri, ...photo });
        setRect(FULL);
      },
      (error) => {
        if (__DEV__) console.warn('[crop] opening the photo failed:', error);
        if (!left) setFailedUri(originalUri);
      },
    );
    return () => {
      left = true;
    };
  }, [originalUri]);

  // Can happen if the app reloaded and lost the photo: start over.
  if (!originalUri) return <Redirect href="/" />;

  // On to the book and page (v1), or straight to the (optional) settings step.
  const goOn = (uri: string) => {
    setPhoto(uri);
    router.push(API_V1 ? '/capture' : '/settings');
  };

  function onUse() {
    once(async () => {
      if (!originalUri) return false;
      if (!opened || isFull(rect)) {
        goOn(originalUri);
        return;
      }
      setWorking(true);
      setCropFailed(false);
      try {
        const cropped = await cropPhoto(originalUri, rect, opened.size);
        if (here.current) goOn(cropped);
      } catch (error) {
        if (__DEV__) console.warn('[crop] cropping failed:', error);
        setCropFailed(true); // the frame stays, to try again
        return false;
      } finally {
        setWorking(false);
      }
    });
  }

  if (failedUri === originalUri) {
    return (
      <SafeAreaView style={styles.screen} edges={['bottom']}>
        <StatusView
          status={{
            kind: 'failed',
            message: strings.crop.openFailed,
            action: { label: strings.crop.useWhole, onPress: () => once(() => goOn(originalUri)) },
          }}
        />
      </SafeAreaView>
    );
  }

  if (!opened || opened.uri !== originalUri) {
    return (
      <SafeAreaView style={styles.screen} edges={['bottom']}>
        <StatusView status={{ kind: 'loading', message: strings.crop.opening }} />
      </SafeAreaView>
    );
  }

  const whole = isFull(rect);
  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <Text style={styles.hint}>{strings.crop.hint}</Text>
      <CropFrame uri={opened.previewUri} photo={opened.size} rect={rect} onChange={setRect} disabled={working} />
      <View style={styles.footer}>
        {cropFailed ? (
          <Banner
            message={strings.crop.failed}
            action={{ label: strings.crop.useWhole, onPress: () => once(() => goOn(originalUri)) }}
          />
        ) : null}
        <Button
          label={working ? strings.crop.working : whole ? strings.crop.use : strings.crop.cropAndUse}
          onPress={onUse}
          disabled={working}
        />
        <Button
          label={strings.crop.reset}
          onPress={() => setRect(FULL)}
          variant="text"
          disabled={whole || working}
        />
      </View>
    </SafeAreaView>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    hint: { ...text.body, color: c.textSecondary, textAlign: 'center', paddingHorizontal: screenPadding, paddingTop: spacing.sm },
    footer: { paddingHorizontal: screenPadding, paddingTop: spacing.sm, paddingBottom: spacing.sm, gap: spacing.xs },
  });
}
