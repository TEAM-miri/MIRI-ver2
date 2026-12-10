// The single source of truth for colors, spacing and text styles.
// Screens and components should never hard-code a color or font size: import from here instead.

import { StyleSheet, useColorScheme, type TextStyle } from 'react-native';

export const lightColors = {
  background: '#FFFFFF',
  text: '#111111',
  textSecondary: '#6B6B6B',
  divider: '#E5E5E5',
  accent: '#D9480F',
  accentSoft: '#FDEBE3',
  onAccent: '#FFFFFF', // text drawn on top of the accent color (e.g. primary button label)
  overlay: 'rgba(255, 255, 255, 0.55)', // laid over the photo on the Analyzing screen to dim it
  surface: '#F4F4F5', // background of neutral notices (Banner "info")
};

// Every palette must have the same keys as the light one (TypeScript checks this for us).
export type Palette = typeof lightColors;

export const darkColors: Palette = {
  background: '#1C1C1E', // soft dark grey (same as iOS dark backgrounds), not pure black
  text: '#F2F2F2',
  textSecondary: '#9A9A9A',
  divider: '#3A3A3C', // lighter than before so the lines still show on grey
  accent: '#FF7A45', // a bit brighter than the light accent so it stays readable on dark grey
  accentSoft: '#3B2218',
  onAccent: '#FFFFFF',
  overlay: 'rgba(28, 28, 30, 0.55)', // the background grey, see-through
  surface: '#2C2C2E',
};

// Returns the palette that matches the phone's light/dark setting.
// It re-renders automatically when the user switches modes.
export function useColors(): Palette {
  return useColorScheme() === 'dark' ? darkColors : lightColors;
}

export const spacing = { xxs: 2, xs: 4, sm: 8, md: 16, lg: 24, xl: 32 };

// Horizontal margin used on every screen.
export const screenPadding = spacing.md;

// Apple and Google both recommend touch targets of at least 44pt.
export const minTouchSize = 44;

export const radius = { sm: 8, md: 12, pill: 999 };

// Thinnest line the screen can draw. Used for dividers.
export const hairline = StyleSheet.hairlineWidth;

// Text styles. Only size and weight live here: colors are added in each component.
// `satisfies` lets TypeScript check that every entry is a valid text style.
export const text = {
  title: { fontSize: 34, fontWeight: '700' },
  sectionLabel: { fontSize: 13, fontWeight: '600' },
  button: { fontSize: 17, fontWeight: '600' },
  word: { fontSize: 24, fontWeight: '700' },
  reading: { fontSize: 13 },
  body: { fontSize: 16, lineHeight: 22 },
  caption: { fontSize: 13, lineHeight: 18 },
  example: { fontSize: 14, lineHeight: 20 },
  tag: { fontSize: 11, fontWeight: '600' },
  stepperValue: { fontSize: 22, fontWeight: '600' },
} satisfies Record<string, TextStyle>;
