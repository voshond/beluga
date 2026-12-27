import { bestImageType, pickPastedImages } from '../chat/paste-images-model.js';
import { appInvoke, inShell } from './boot-mode.js';
import { inApp } from './boot.js';
import { imageTypeOf, mayHideImage } from './clipboard-image-model.js';
import { keyPlatform } from './shortcuts-model.js';

/**
 * The clipboard's picture as the app reads it, its own bytes and type (BLG-109): WebKitGTK hands
 * the page only a PNG, so a JPEG, WebP or GIF would paste empty. Undefined where the app has no
 * such read (a browser, macOS and Windows, whose web views hand over the real file).
 */
const nativeClipboardImage = async (): Promise<File | undefined> => {
  if (!inShell()) return undefined;
  const offered = await appInvoke<string[]>('clipboard_image_types').catch(() => []);
  const type = bestImageType(offered);
  if (!type) return undefined;
  const bytes = await appInvoke<ArrayBuffer>('clipboard_image', { mime: type }).catch(() => undefined);
  if (!bytes || bytes.byteLength === 0) return undefined;
  return new File([bytes], `image.${type.slice('image/'.length)}`, { type });
};

/** A paste's pictures: the app's read of the clipboard where it has one, else the web view's. */
export const pastedImages = async (offered: readonly File[]): Promise<File[]> => {
  const native = await nativeClipboardImage();
  return native ? [native] : pickPastedImages(offered);
};

/**
 * Paste an image in the Linux app. Its web view (WebKitGTK) fires the paste event with nothing in
 * it when an image was copied: no items, no types. So on an empty paste the app is asked for the
 * image (src-tauri/src/clipboard_read.rs). A Mac, Windows and a browser give the page the image itself.
 */

/**
 * The image behind an empty paste. Undefined at once when the paste isn't one (the caller goes on
 * as before); else a promise of the image, or of undefined when the clipboard has none.
 */
export function hiddenImage(e: { readonly clipboardData: DataTransfer; preventDefault(): void }): Promise<File | undefined> | undefined {
  const data = e.clipboardData;
  const files = [...data.items].filter((i) => i.kind === 'file').length;
  if (!mayHideImage({ platform: keyPlatform(), inApp: inApp(), text: data.getData('text/plain'), files })) return undefined;
  // Nothing for the web view to paste: it needn't read the clipboard again while the image is on its way.
  if (!data.types.length) e.preventDefault();
  return readImage();
}

async function readImage(): Promise<File | undefined> {
  const bytes = new Uint8Array(await appInvoke<ArrayBuffer>('read_clipboard_image'));
  const type = imageTypeOf(bytes);
  return type ? new File([bytes], `image.${type.slice('image/'.length)}`, { type }) : undefined;
}
