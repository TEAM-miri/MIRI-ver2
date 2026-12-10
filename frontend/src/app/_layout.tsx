import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useColorScheme } from 'react-native';

import { HomeButton } from '@/components/HomeButton';
import { LanguageProvider, useStrings } from '@/language';
import { ScanProvider } from '@/scan-context';
import { SettingsProvider } from '@/settings-context';
import { darkColors, lightColors, useColors } from '@/theme';

// Root layout: a native stack navigator (each screen slides in on top of the previous one).
export default function RootLayout() {
  const isDark = useColorScheme() === 'dark';
  const base = isDark ? DarkTheme : DefaultTheme;
  const c = isDark ? darkColors : lightColors;

  // Give the navigation header our colors, so it matches the screens in light and dark mode.
  const navigationTheme = {
    ...base,
    colors: { ...base.colors, primary: c.accent, background: c.background, card: c.background, text: c.text, border: c.divider },
  };

  return (
    <LanguageProvider>
      {/* Inside LanguageProvider: the meaning language is the app language. */}
      <SettingsProvider>
        <ThemeProvider value={navigationTheme}>
          <ScanProvider>
            <Screens />
            <StatusBar style="auto" />
          </ScanProvider>
        </ThemeProvider>
      </SettingsProvider>
    </LanguageProvider>
  );
}

// Inside LanguageProvider, so the header titles follow the app language.
function Screens() {
  const strings = useStrings();
  const colors = useColors();
  return (
    <Stack
      screenOptions={{
        headerShadowVisible: false,
        headerBackButtonDisplayMode: 'minimal',
        // A solid header, so every screen starts under it. From SDK 58, iOS 26 and later
        // otherwise make it see-through and put the top of the screen behind it.
        headerTransparent: false,
        headerStyle: { backgroundColor: colors.background },
        // Opposite the back button, on every screen that has one.
        headerRight: () => <HomeButton />,
      }}>
      {/* Home draws its own big title, so it has no header bar. */}
      <Stack.Screen name="index" options={{ headerShown: false }} />
      {/* No swipe back: dragging the left side of the crop frame would close the screen. */}
      <Stack.Screen name="crop" options={{ title: strings.crop.title, gestureEnabled: false }} />
      <Stack.Screen name="capture" options={{ title: strings.capture.title }} />
      <Stack.Screen name="settings" options={{ title: strings.settings.title }} />
      <Stack.Screen name="preferences" options={{ title: strings.prefs.title }} />
      <Stack.Screen name="analyzing" options={{ title: strings.analyzing.title }} />
      <Stack.Screen name="results" options={{ title: strings.results.title }} />
      <Stack.Screen name="review" options={{ title: strings.review.title }} />
      <Stack.Screen name="quiz/index" options={{ title: strings.quiz.title }} />
      <Stack.Screen name="quiz/[attemptId]" options={{ title: strings.quiz.resultTitle }} />
      <Stack.Screen name="quiz/history" options={{ title: strings.quiz.history }} />
      <Stack.Screen name="study/index" options={{ title: strings.study.title }} />
      {/* Sets its own title: the word. */}
      <Stack.Screen name="study/[wordId]" options={{ title: '' }} />
      <Stack.Screen name="books/index" options={{ title: strings.books.title }} />
      {/* These set their own title: the book's name, and the page number. */}
      <Stack.Screen name="books/[bookId]/index" options={{ title: '' }} />
      <Stack.Screen name="books/[bookId]/ask" options={{ title: '' }} />
      <Stack.Screen name="pages/[pageId]" options={{ title: strings.page.title }} />
      <Stack.Screen name="saved/index" options={{ title: strings.saved.title }} />
      {/* The reopened list sets its own title (the list's name). */}
      <Stack.Screen name="saved/[id]" options={{ title: '' }} />
    </Stack>
  );
}
