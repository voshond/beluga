import { appInvoke, inShell, missingCommand } from './boot-mode.js';
import { chooseImages, imageTypeOf, mayHideImage, readsImages } from './clipboard-image-model.js';
import { keyPlatform } from './shortcuts-model.js';

/**
 * Paste an image in a message box. In the Linux app the web view (WebKitGTK) fires the paste event
 * with nothing in it when an image was copied, or with only a PNG (empty when it was a JPEG, WebP
 * or GIF). So there the app reads the clipboard itself, once a paste (src-tauri/src/clipboard_read.rs),
 * also as a client of a server. A Mac, Windows and a browser give the page the image itself.
 */

/**
 * The images of a paste. Undefined at once when it has none (the caller goes on as before); else a
 * promise of them, empty when the clipboard has none after all. It rejects when one couldn't be read.
 */
export function pastedImages(e: { readonly clipboardData: DataTransfer; preventDefault(): void }): Promise<File[]> | undefined {
  const data = e.clipboardData;
  const files = [...data.items].filter((i) => i.kind === 'file');
  const offered = files.filter((i) => i.type.startsWith('image/')).flatMap((i) => i.getAsFile() ?? []);
  const here = { platform: keyPlatform(), shell: inShell() };
  if (!offered.length && !mayHideImage({ ...here, text: data.getData('text/plain'), files: files.length })) return undefined;
  // Nothing for the web view to paste: it needn't read the clipboard again while the image is on its way.
  if (offered.length || !data.types.length) e.preventDefault();
  return chooseImages(offered, readsImages(here) ? readImage : undefined);
}

async function readImage(): Promise<File | undefined> {
  const read = await appInvoke<ArrayBuffer>('read_clipboard_image').catch((err: Error | string) => {
    throw missingCommand(err) ? new Error('This app is too old to read it. Update Beluga on this computer.') : err;
  });
  const bytes = new Uint8Array(read);
  const type = imageTypeOf(bytes);
  return type ? new File([bytes], `image.${type.slice('image/'.length)}`, { type }) : undefined;
}
