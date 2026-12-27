import { expect, test, type Locator, type Page } from './fixtures.js';
import { NAVIGATOR_PLATFORMS, pageUserAgent } from './platform.js';

/**
 * A pasted JPEG, WebP or GIF goes as it is, its own bytes and type (BLG-109): never an empty
 * "image.png" (WebKitGTK's paste), never converted. One picture offered several ways goes once.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)').last();

const IMAGES = {
  'image/png': 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDK+mmyAAAAABJRU5ErkJggg==',
  'image/jpeg':
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAEAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABgj/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABykX//Z',
  'image/webp': 'UklGRjoAAABXRUJQVlA4IC4AAACQAQCdASoEAAQAAUAmJaACdLoAA5gA/vtV4/+lwf/S4P/pcH/pcH8bss4bpAAA',
  // Two frames, red then green: it stays animated only if these bytes go as they are.
  'image/gif': 'R0lGODlhBAAEAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAABAAEAAACBISPCQUAIfkEABQAAAAsAAAAAAQABACAAP8AAAAAAgSEjwkFADs=',
} as const;
type Mime = keyof typeof IMAGES;

/** What the box asked Beluga to keep: [extension, base64] per `attachments.add`. */
const watchAdds = async (page: Page): Promise<Array<[string, string]>> => {
  const adds: Array<[string, string]> = [];
  await page.routeWebSocket(/.*/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const frame = typeof message === 'string' && message.startsWith('{') ? (JSON.parse(message) as { t?: string; method?: string; args?: [string, string] }) : undefined;
      if (frame?.t === 'call' && frame.method === 'attachments.add' && frame.args) adds.push(frame.args);
      server.send(message);
    });
  });
  return adds;
};

/** A paste the way a web view hands it over: each picture a file, `empty` ones with no bytes (WebKitGTK's for a JPEG). */
const paste = (box: Locator, files: ReadonlyArray<{ type: string; b64: string; name?: string }>) =>
  box.evaluate((el, list) => {
    const data = new DataTransfer();
    for (const f of list) data.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name ?? `image.${f.type.split('/')[1]}`, { type: f.type }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, files);

const openGroupChat = async (page: Page): Promise<Locator> => {
  await page.goto('/');
  await sidebar(page).getByRole('button', { name: 'Group chat' }).click();
  const box = composer(page);
  await box.fill('');
  await box.focus();
  return box;
};

const tray = (page: Page) => page.getByRole('group', { name: 'Images to send' }).last();

for (const mime of ['image/jpeg', 'image/webp', 'image/gif', 'image/png'] as const) {
  test(`a pasted ${mime} goes with its own bytes and type`, async ({ page }) => {
    const adds = await watchAdds(page);
    const box = await openGroupChat(page);
    await paste(box, [{ type: mime, b64: IMAGES[mime] }]);
    await expect.poll(() => adds.length).toBe(1);
    expect(adds[0]![0]).toBe(mime.split('/')[1]);
    expect(adds[0]![1]).toBe(IMAGES[mime]);
    await expect(box).toHaveValue(/\[(?:image \d+|\d+[  ][^\]\n]+)\] $/);
    await expect(tray(page).locator('img')).toHaveCount(1);
    await expect(tray(page).locator('img')).toHaveJSProperty('complete', true);
  });
}

test('one picture offered as JPEG, PNG and WebP goes once, as its PNG', async ({ page }) => {
  const adds = await watchAdds(page);
  const box = await openGroupChat(page);
  await paste(box, (['image/jpeg', 'image/png', 'image/webp'] as const).map((type) => ({ type, b64: IMAGES[type] })));
  await expect.poll(() => adds.length).toBe(1);
  expect(adds[0]).toEqual(['png', IMAGES['image/png']]);
  await page.waitForTimeout(300);
  expect(adds).toHaveLength(1);
  await expect(tray(page).locator('img')).toHaveCount(1);
});

/** The Linux app's shell, from here on. Its clipboard read gives `b64`'s bytes, or fails with `error`. */
const inLinuxApp = (page: Page, clipboard: { b64?: string; error?: string }) =>
  page.evaluate(({ b64, error }) => {
    const calls: string[] = [];
    Object.assign(globalThis, {
      __pasteCalls: calls,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (cmd: string) => {
          const name = cmd.replace(/^plugin:beluga\|/, '');
          calls.push(name);
          if (name !== 'read_clipboard_image') throw `unknown command ${cmd}`;
          if (error) throw error;
          return Uint8Array.from(atob(b64 ?? ''), (c) => c.charCodeAt(0)).buffer;
        },
      },
    });
  }, clipboard);

/** What the page asked the app for; the page is a browser's again after. */
const leaveApp = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const app = globalThis as unknown as { __pasteCalls: string[]; __TAURI_INTERNALS__?: object };
    delete app.__TAURI_INTERNALS__;
    return app.__pasteCalls;
  });

test.describe('in the Linux app', () => {
  // The specs' page is a Mac's (platform.ts), and only the Linux app reads the clipboard itself.
  test.use({ userAgent: pageUserAgent('linux') });
  test.beforeEach(({ page }) => page.addInitScript((platform: string) => Object.defineProperty(navigator, 'platform', { get: () => platform }), NAVIGATOR_PLATFORMS.linux));

  for (const [what, offered] of [
    ['an empty paste', []],
    ['an empty image.png', [{ type: 'image/png', b64: '' }]],
    ['a PNG made from it', [{ type: 'image/png', b64: IMAGES['image/png'] }]],
  ] as const) {
    test(`a JPEG WebKitGTK pastes as ${what} goes as it is, read once`, async ({ page }) => {
      const adds = await watchAdds(page);
      const box = await openGroupChat(page);
      await inLinuxApp(page, { b64: IMAGES['image/jpeg'] });
      await paste(box, offered);
      await expect.poll(() => adds.length).toBe(1);
      await page.waitForTimeout(300);
      expect(await leaveApp(page)).toEqual(['read_clipboard_image']);
      expect(adds).toEqual([['jpeg', IMAGES['image/jpeg']]]);
      await expect(tray(page).locator('img')).toHaveCount(1);
    });
  }

  test('an app too old to read the clipboard keeps the web view’s PNG, and says so when there is none', async ({ page }) => {
    const adds = await watchAdds(page);
    const box = await openGroupChat(page);
    await inLinuxApp(page, { error: 'Command read_clipboard_image not found' });
    await paste(box, [{ type: 'image/png', b64: IMAGES['image/png'] }]);
    await expect.poll(() => adds.length).toBe(1);
    expect(adds[0]).toEqual(['png', IMAGES['image/png']]);
    await paste(box, [{ type: 'image/png', b64: '' }]);
    await expect(page.getByText('Couldn’t paste the image: This app is too old to read it.')).toBeVisible();
    await leaveApp(page);
    expect(adds).toHaveLength(1);
  });
});
