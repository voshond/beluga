import { bootMode, native } from './boot.js';
import { commandName } from './boot-mode.js';
import { dataUrlBytes } from './data-url.js';

/**
 * The browser's clipboard the old way, for a page that isn't a secure context (Beluga in a browser
 * over plain http on your network, docs/web.md): there navigator.clipboard doesn't exist at all.
 * A copy command, during the click that asked for it, with what to copy put in by its copy event.
 */
function copyByCommand(text: string, html?: string): void {
  const onCopy = (e: ClipboardEvent): void => {
    e.clipboardData?.setData('text/plain', text);
    if (html) e.clipboardData?.setData('text/html', html);
    e.preventDefault();
  };
  // Something selected, or some browsers don't fire the copy at all; given back afterwards.
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  const sel = document.getSelection();
  const ranges = sel ? Array.from({ length: sel.rangeCount }, (_, i) => sel.getRangeAt(i)) : [];
  document.body.appendChild(area);
  area.select();
  document.addEventListener('copy', onCopy, true);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } finally {
    document.removeEventListener('copy', onCopy, true);
    area.remove();
    if (sel) {
      sel.removeAllRanges();
      for (const r of ranges) sel.addRange(r);
    }
    focused?.focus({ preventScroll: true });
  }
  if (!ok) throw new Error("The browser didn't allow copying");
}

/** Put text on the clipboard (the app's own clipboard, or the browser's). */
export async function copyText(text: string): Promise<void> {
  if (native('clipboard')) {
    const { writeText } = await import('@tauri-apps/plugin-clipboard-manager');
    await writeText(text);
  } else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
  else copyByCommand(text);
}

/**
 * Put HTML on the clipboard with its plain text beside it: a table pastes as a table where the
 * other side reads HTML (Sheets, Numbers, Docs, Notion), and as the text everywhere else.
 */
export async function copyRich(html: string, text: string): Promise<void> {
  if (native('clipboard')) {
    const { writeHtml } = await import('@tauri-apps/plugin-clipboard-manager');
    await writeHtml(html, text);
  } else if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
  } else copyByCommand(text, html);
}

/**
 * Put a PNG on the clipboard. The app writes it through its own clipboard: WebKit refuses a
 * picture written after an await, once the click no longer counts. A browser gets the picture
 * as a promise, so the write starts inside the click and the bytes follow.
 */
export async function copyPng(png: Blob | Promise<Blob>): Promise<void> {
  if (native('clipboard')) await copyImageBlob(await png);
  else await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

/** The types the app puts on the clipboard as they are (the rest is copied as PNG). */
export const KEPT_IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/**
 * Put a picture on the clipboard in its own format: a PNG pastes as a PNG, a JPEG as a JPEG.
 * The clipboard plugin's writeImage hands the Mac decoded pixels, which it keeps as TIFF (a paste
 * into Finder made a .tiff), so the app writes the file's bytes itself; the plugin is the fallback
 * where that isn't there (not a Mac).
 */
export async function copyImageBlob(image: Blob): Promise<void> {
  // A browser takes only PNG pictures.
  if (!native('clipboard')) return copyPng(image.type === 'image/png' ? image : pngOf(URL.createObjectURL(image)));
  const bytes = new Uint8Array(await image.arrayBuffer());
  const { invoke } = await import('@tauri-apps/api/core');
  const command = commandName('copy_image_data', bootMode());
  try {
    await invoke(command, bytes, { headers: { 'x-image-type': image.type || 'image/png' } });
    return;
  } catch (err) {
    if (String(err) !== 'unsupported') throw err instanceof Error ? err : new Error(String(err));
  }
  const { writeImage } = await import('@tauri-apps/plugin-clipboard-manager');
  await writeImage(bytes);
}

/**
 * A picture's PNG from its URL, without fetch: the app's CSP (connect-src) refuses fetch on data:
 * and blob: URLs. A PNG data URL is decoded as it is; anything else (a blob: URL, a JPEG) is drawn
 * on a canvas and saved as PNG, which every app pastes.
 */
export function pngOf(url: string): Promise<Blob> {
  const bytes = dataUrlBytes(url, 'image/png');
  if (bytes) return Promise.resolve(new Blob([bytes], { type: 'image/png' }));
  return new Promise<Blob>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d')?.drawImage(img, 0, 0);
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't convert the image"))), 'image/png');
    };
    img.onerror = () => reject(new Error("Couldn't read the image"));
    img.src = url;
  });
}
