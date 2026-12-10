// The photo with a crop frame on it: drag a corner or an edge to resize, the inside to move.
// Uses React Native's own touch events, so it's the same on phones and on the web.

import { useState } from 'react';
import { Image, StyleSheet, View, type GestureResponderEvent } from 'react-native';

import { containBox, dragRect, pickHandle, type Handle, type Rect, type Size } from '@/crop-geometry';
import { useStrings } from '@/language';
import { useColors, type Palette } from '@/theme';

// Room around the photo, so a corner at the photo's edge can still be grabbed.
const MARGIN = 24;
// How far from a corner a touch still grabs it, and the smallest frame, in screen points.
const REACH = 32;
const MIN_SIDE = 64;
const CORNER = 22;

type Props = {
  uri: string;
  photo: Size; // only its proportions matter here
  rect: Rect;
  onChange: (rect: Rect) => void;
  disabled: boolean;
};

type Drag = { handle: Handle; start: Rect; pageX: number; pageY: number };

export function CropFrame({ uri, photo, rect, onChange, disabled }: Props) {
  const strings = useStrings();
  const styles = createStyles(useColors());
  const [area, setArea] = useState<Size | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);

  const box = area && area.width > MARGIN * 2 && area.height > MARGIN * 2 ? containBox(area, photo, MARGIN) : null;

  function onGrant({ nativeEvent }: GestureResponderEvent) {
    if (!box) return;
    const handle = pickHandle(
      rect,
      { x: (nativeEvent.locationX - box.x) / box.width, y: (nativeEvent.locationY - box.y) / box.height },
      { x: REACH / box.width, y: REACH / box.height },
    );
    setDrag(handle ? { handle, start: rect, pageX: nativeEvent.pageX, pageY: nativeEvent.pageY } : null);
  }

  function onMove({ nativeEvent }: GestureResponderEvent) {
    if (!box || !drag) return;
    onChange(
      dragRect(drag.start, drag.handle, (nativeEvent.pageX - drag.pageX) / box.width, (nativeEvent.pageY - drag.pageY) / box.height, {
        width: Math.min(1, MIN_SIDE / box.width),
        height: Math.min(1, MIN_SIDE / box.height),
      }),
    );
  }

  const frame = box && {
    left: box.x + rect.x * box.width,
    top: box.y + rect.y * box.height,
    width: rect.width * box.width,
    height: rect.height * box.height,
  };

  return (
    <View style={styles.area} onLayout={({ nativeEvent }) => setArea(nativeEvent.layout)}>
      {box && frame ? (
        <>
          <Image
            source={{ uri }}
            style={[styles.photo, { left: box.x, top: box.y, width: box.width, height: box.height }]}
            resizeMode="stretch" // the box already has the photo's proportions
            accessibilityLabel={strings.crop.photoLabel}
          />
          {/* Everything outside the frame is dimmed: above, below, left, right. */}
          <View style={[styles.dim, { left: box.x, top: box.y, width: box.width, height: frame.top - box.y }]} />
          <View
            style={[
              styles.dim,
              { left: box.x, top: frame.top + frame.height, width: box.width, height: box.y + box.height - frame.top - frame.height },
            ]}
          />
          <View style={[styles.dim, { left: box.x, top: frame.top, width: frame.left - box.x, height: frame.height }]} />
          <View
            style={[
              styles.dim,
              {
                left: frame.left + frame.width,
                top: frame.top,
                width: box.x + box.width - frame.left - frame.width,
                height: frame.height,
              },
            ]}
          />
          <View style={[styles.frame, frame]}>
            <View style={[styles.corner, styles.topLeft]} />
            <View style={[styles.corner, styles.topRight]} />
            <View style={[styles.corner, styles.bottomLeft]} />
            <View style={[styles.corner, styles.bottomRight]} />
          </View>
        </>
      ) : null}
      {/* One layer on top takes every touch, so its coordinates are always the area's. */}
      <View
        testID="crop-touch"
        style={styles.touch}
        onStartShouldSetResponder={() => !disabled}
        onMoveShouldSetResponder={() => !disabled}
        // Once dragging, nothing else (e.g. a system gesture handled by the app) takes over.
        onResponderTerminationRequest={() => false}
        onResponderGrant={onGrant}
        onResponderMove={onMove}
        onResponderRelease={() => setDrag(null)}
        onResponderTerminate={() => setDrag(null)}
      />
    </View>
  );
}

function createStyles(c: Palette) {
  return StyleSheet.create({
    area: { flex: 1, overflow: 'hidden' },
    touch: StyleSheet.absoluteFill,
    photo: { position: 'absolute' },
    dim: { position: 'absolute', backgroundColor: 'rgba(0, 0, 0, 0.55)' },
    frame: { position: 'absolute', borderWidth: 2, borderColor: c.accent },
    corner: { position: 'absolute', width: CORNER, height: CORNER, borderColor: c.accent },
    topLeft: { left: -4, top: -4, borderLeftWidth: 6, borderTopWidth: 6 },
    topRight: { right: -4, top: -4, borderRightWidth: 6, borderTopWidth: 6 },
    bottomLeft: { left: -4, bottom: -4, borderLeftWidth: 6, borderBottomWidth: 6 },
    bottomRight: { right: -4, bottom: -4, borderRightWidth: 6, borderBottomWidth: 6 },
  });
}
