// Opening and cropping a photo on the phone, before anything is uploaded (app/crop.tsx).

import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

import { toPixels, type Rect, type Size } from '@/crop-geometry';

// Enough to see the text while cropping, light enough to drag smoothly.
const PREVIEW_SIDE = 1600;

type Releasable = { release: () => void };

/**
 * Frees images now. The manipulator keeps each one in native memory (tens of MB for a photo)
 * until JavaScript garbage collection, which can be much later. Steps that never ran left
 * their variable undefined.
 */
export function releaseImages(...objects: (Releasable | undefined)[]): void {
  for (const object of objects) {
    try {
      object?.release();
    } catch {
      // Already released: nothing left to free.
    }
  }
}

type ManipulatorContext = ReturnType<typeof ImageManipulator.manipulate>;
type NativeImage = Awaited<ReturnType<ManipulatorContext['renderAsync']>>;

/**
 * The photo's real size and a smaller copy to show. Both come from the manipulator, which
 * turns a sideways camera photo upright, so what is shown is exactly what gets cropped.
 */
export async function openPhoto(uri: string): Promise<{ previewUri: string; size: Size }> {
  const readContext = ImageManipulator.manipulate(uri);
  let original: NativeImage | undefined;
  let resizeContext: ManipulatorContext | undefined;
  let preview: NativeImage | undefined;
  try {
    original = await readContext.renderAsync();
    const size = { width: original.width, height: original.height };
    const scale = Math.min(1, PREVIEW_SIDE / Math.max(size.width, size.height));
    resizeContext = ImageManipulator.manipulate(original);
    resizeContext.resize({ width: Math.round(size.width * scale), height: Math.round(size.height * scale) });
    preview = await resizeContext.renderAsync();
    const saved = await preview.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 });
    return { previewUri: saved.uri, size };
  } finally {
    releaseImages(preview, resizeContext, original, readContext);
  }
}

/** A new file with only that part of the photo, in full resolution. */
export async function cropPhoto(uri: string, rect: Rect, size: Size): Promise<string> {
  const context = ImageManipulator.manipulate(uri);
  let cropped: NativeImage | undefined;
  try {
    context.crop(toPixels(rect, size));
    cropped = await context.renderAsync();
    // Little loss here: the upload compresses it once more (scan.ts).
    const saved = await cropped.saveAsync({ format: SaveFormat.JPEG, compress: 0.95 });
    return saved.uri;
  } finally {
    releaseImages(cropped, context);
  }
}
