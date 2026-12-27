import { describe, expect, it, vi } from 'vitest';
import { chooseImages, imageTypeOf, mayHideImage, readsImages } from '../packages/mac/src/lib/clipboard-image-model.js';

/** The Linux app's web view hides a copied image from the page: an empty paste asks the app for it. */
describe('an image pasted in the Linux app', () => {
  const empty = { platform: 'linux', shell: true, text: '', files: 0 } as const;

  it('asks the app only for an empty paste there', () => {
    expect(mayHideImage(empty)).toBe(true);
    // Words win, and an image the page has is taken as it is (never attached twice).
    expect(mayHideImage({ ...empty, text: 'A1\tB1' })).toBe(false);
    expect(mayHideImage({ ...empty, files: 1 })).toBe(false);
    expect(mayHideImage({ ...empty, platform: 'mac' })).toBe(false);
    expect(mayHideImage({ ...empty, platform: 'windows' })).toBe(false);
    expect(mayHideImage({ ...empty, shell: false })).toBe(false);
  });

  it('knows the image by its bytes', () => {
    const bytes = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
    expect(imageTypeOf(bytes('\x89PNG\r\n\x1a\n\0\0\0\r'))).toBe('image/png');
    expect(imageTypeOf(bytes('\xff\xd8\xff\xe0'))).toBe('image/jpeg');
    expect(imageTypeOf(bytes('RIFF\x01\x02\x03\x04WEBPVP8 '))).toBe('image/webp');
    expect(imageTypeOf(bytes('RIFF\x01\x02\x03\x04WAVEfmt '))).toBeUndefined();
    expect(imageTypeOf(new Uint8Array())).toBeUndefined();
  });
});

/** One paste, one image, read once, with its own bytes (BLG-109). */
describe('the images a paste attaches', () => {
  const file = (type: string, size = 10, name = `image.${type.split('/')[1]}`) => ({ name, type, size });
  type Picture = ReturnType<typeof file>;
  const reads = (found: Picture | undefined) => vi.fn(async (): Promise<Picture | undefined> => found);
  const fails = () => vi.fn(async (): Promise<Picture | undefined> => Promise.reject(new Error('not sent')));

  it('reads the clipboard only in the Linux app', () => {
    expect(readsImages({ platform: 'linux', shell: true })).toBe(true);
    expect(readsImages({ platform: 'linux', shell: false })).toBe(false);
    expect(readsImages({ platform: 'mac', shell: true })).toBe(false);
    expect(readsImages({ platform: 'windows', shell: true })).toBe(false);
  });

  it('takes the original, once, over what the web view offers', async () => {
    for (const type of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) {
      const original = file(type, 99);
      for (const offered of [[], [file('image/png', 0)], [file('image/png')], [file('image/png'), file('image/jpeg')]]) {
        const read = reads(original);
        expect(await chooseImages(offered, read)).toEqual([original]);
        expect(read).toHaveBeenCalledTimes(1);
      }
    }
  });

  it('keeps the web view’s image when the read finds none or fails', async () => {
    expect(await chooseImages([file('image/png')], reads(undefined))).toEqual([file('image/png')]);
    expect(await chooseImages([file('image/png')], fails())).toEqual([file('image/png')]);
    expect(await chooseImages([file('image/jpeg')])).toEqual([file('image/jpeg')]);
  });

  it('keeps copied files as they are, without a read', async () => {
    const files = [file('image/png', 10, 'a.png'), file('image/jpeg', 10, 'b.jpg')];
    const read = reads(file('image/png', 99));
    expect(await chooseImages(files, read)).toEqual(files);
    expect(read).not.toHaveBeenCalled();
  });

  it('says so when an image was pasted and there is nothing to attach', async () => {
    await expect(chooseImages([file('image/png', 0)], fails())).rejects.toThrow('not sent');
    await expect(chooseImages([], fails())).rejects.toThrow('not sent');
    await expect(chooseImages([file('image/png', 0)], reads(undefined))).rejects.toThrow('no image data');
    // An empty paste with no image behind it is no failure.
    expect(await chooseImages([], reads(undefined))).toEqual([]);
  });
});
