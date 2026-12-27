import { type PastedImage, pickPastedImages, rendition } from '../chat/paste-images-model.js';
import type { KeyPlatform } from './shortcuts-model.js';

/** The rules of an image pasted in the Linux app (clipboard-image.ts), on plain values. */

/** Whether the app reads the clipboard's image itself: only on Linux. Elsewhere the web view hands over the real file. */
export const readsImages = (o: { readonly platform: KeyPlatform; readonly shell: boolean }): boolean => o.platform === 'linux' && o.shell;

/** Whether a paste may be an image the page can't see. Words win: copied cells carry a picture of themselves too. */
export const mayHideImage = (o: { readonly platform: KeyPlatform; readonly shell: boolean; readonly text: string; readonly files: number }): boolean =>
  readsImages(o) && !o.files && !o.text;

/** An image file's type by its first bytes; undefined when it is none the message box takes. */
export function imageTypeOf(bytes: Uint8Array): string | undefined {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  if (head.startsWith('\x89PNG')) return 'image/png';
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (head.startsWith('GIF8')) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'image/webp';
  return undefined;
}

/**
 * The images a paste attaches. `offered` are the page's own; `read` is the app's read of the
 * clipboard, where it has one. That read wins, as it has the original bytes (BLG-109). The page's
 * images go when it finds none or fails, and for copied files, which have names of their own.
 * Throws when an image was pasted and there is nothing to attach.
 */
export async function chooseImages<T extends PastedImage>(offered: readonly T[], read?: () => Promise<T | undefined>): Promise<T[]> {
  const usable = pickPastedImages(offered);
  const original =
    read && offered.every(rendition)
      ? await read().catch((err: Error | string) => {
          if (usable.length) return undefined;
          throw err;
        })
      : undefined;
  const images = original ? [original] : usable;
  if (offered.length && !images.length) throw new Error('The clipboard has no image data for it');
  return images;
}
