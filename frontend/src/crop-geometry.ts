// The math of the crop screen (app/crop.tsx). A crop is kept as fractions of the photo (0 to 1),
// so it doesn't depend on the screen size or on the photo's resolution.
// No Expo dependencies, so Node tests can run it.

export type Size = { width: number; height: number };
export type Point = { x: number; y: number };
export type Rect = Point & Size;

export const FULL: Rect = { x: 0, y: 0, width: 1, height: 1 };

/** Corners, edges, or the whole frame. */
export type Handle = 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight' | 'top' | 'bottom' | 'left' | 'right' | 'move';

export function isFull(rect: Rect): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) < 0.002;
  return near(rect.x, 0) && near(rect.y, 0) && near(rect.width, 1) && near(rect.height, 1);
}

/** Where a photo is drawn inside an area: as large as fits, centered, with `margin` around it. */
export function containBox(area: Size, photo: Size, margin: number): Rect {
  const width = Math.max(0, area.width - margin * 2);
  const height = Math.max(0, area.height - margin * 2);
  const scale = Math.min(width / photo.width, height / photo.height);
  const box = { width: photo.width * scale, height: photo.height * scale };
  return { ...box, x: (area.width - box.width) / 2, y: (area.height - box.height) / 2 };
}

/**
 * What a touch grabs: the nearest corner within reach, else an edge within reach, else the
 * frame when it's inside. `point` and `reach` are fractions of the photo, like `rect`.
 */
export function pickHandle(rect: Rect, point: Point, reach: Point): Handle | null {
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const corners: [Handle, number, number][] = [
    ['topLeft', rect.x, rect.y],
    ['topRight', right, rect.y],
    ['bottomLeft', rect.x, bottom],
    ['bottomRight', right, bottom],
  ];
  let best: Handle | null = null;
  let bestDistance = Infinity;
  for (const [handle, x, y] of corners) {
    const dx = Math.abs(point.x - x) / reach.x;
    const dy = Math.abs(point.y - y) / reach.y;
    const distance = Math.hypot(dx, dy);
    if (dx <= 1 && dy <= 1 && distance < bestDistance) {
      best = handle;
      bestDistance = distance;
    }
  }
  if (best) return best;

  const betweenX = point.x > rect.x && point.x < right;
  const betweenY = point.y > rect.y && point.y < bottom;
  const edges: [Handle, number, boolean][] = [
    ['top', Math.abs(point.y - rect.y) / reach.y, betweenX],
    ['bottom', Math.abs(point.y - bottom) / reach.y, betweenX],
    ['left', Math.abs(point.x - rect.x) / reach.x, betweenY],
    ['right', Math.abs(point.x - right) / reach.x, betweenY],
  ];
  // Half the reach: the middle of a small frame should still move it.
  for (const [handle, distance, between] of edges) {
    if (between && distance <= 0.5 && distance < bestDistance) {
      best = handle;
      bestDistance = distance;
    }
  }
  if (best) return best;
  return betweenX && betweenY ? 'move' : null;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

/**
 * The frame after dragging a handle by (dx, dy) from where it was. Stays inside the photo and
 * never gets smaller than `min`.
 */
export function dragRect(start: Rect, handle: Handle, dx: number, dy: number, min: Size): Rect {
  if (handle === 'move') {
    return { ...start, x: clamp(start.x + dx, 0, 1 - start.width), y: clamp(start.y + dy, 0, 1 - start.height) };
  }
  let left = start.x;
  let top = start.y;
  let right = start.x + start.width;
  let bottom = start.y + start.height;
  if (handle === 'left' || handle === 'topLeft' || handle === 'bottomLeft') left = clamp(left + dx, 0, right - min.width);
  if (handle === 'right' || handle === 'topRight' || handle === 'bottomRight') right = clamp(right + dx, left + min.width, 1);
  if (handle === 'top' || handle === 'topLeft' || handle === 'topRight') top = clamp(top + dy, 0, bottom - min.height);
  if (handle === 'bottom' || handle === 'bottomLeft' || handle === 'bottomRight') bottom = clamp(bottom + dy, top + min.height, 1);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The crop in whole pixels of the photo, never outside it and never empty. */
export function toPixels(rect: Rect, photo: Size): { originX: number; originY: number; width: number; height: number } {
  const originX = clamp(Math.round(rect.x * photo.width), 0, photo.width - 1);
  const originY = clamp(Math.round(rect.y * photo.height), 0, photo.height - 1);
  return {
    originX,
    originY,
    width: clamp(Math.round(rect.width * photo.width), 1, photo.width - originX),
    height: clamp(Math.round(rect.height * photo.height), 1, photo.height - originY),
  };
}
