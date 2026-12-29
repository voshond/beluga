import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { pretendSystem } from '../../src/core/gateway/demo-system.js';
import { deviceInfo, linuxDisplayEnv, parseOsRelease } from '../../src/core/gateway/device.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('a friend’s screenshot and device info on Linux', () => {
  it('finds the desktop when Beluga was started without one (a service, ssh, another tty)', () => {
    const look = (env: Record<string, string>, files: Record<string, string[]>) => ({ env, runtimeDir: '/run/user/1000', home: '/home/v', list: (d: string) => files[d] ?? [], exists: (f: string) => f === '/home/v/.Xauthority' });
    expect(linuxDisplayEnv(look({ DISPLAY: ':1' }, { '/tmp/.X11-unix': ['X0'] }))).toEqual({});
    expect(linuxDisplayEnv(look({}, { '/run/user/1000': ['wayland-0.lock', 'wayland-0', 'pipewire-0'], '/tmp/.X11-unix': ['X0'] }))).toEqual({ WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/1000' });
    expect(linuxDisplayEnv(look({}, { '/run/user/1000': ['pipewire-0'], '/tmp/.X11-unix': ['X1', 'X0'] }))).toEqual({ DISPLAY: ':0', XAUTHORITY: '/home/v/.Xauthority' });
    expect(linuxDisplayEnv(look({}, {}))).toEqual({});
  });

  it('reads the distribution, model, battery and launcher apps', async () => {
    const info = await deviceInfo(pretendSystem({ platform: 'linux' }));
    expect(info).toMatchObject({ os: 'Ubuntu 24.04.1 LTS', model: 'ThinkPad X1 Carbon Gen 12', battery: { percent: 71, charging: true, power: 'AC Power' }, where: 'linux' });
    expect(info.apps).toEqual(['code', 'firefox', 'gnome.Nautilus']);
    expect(parseOsRelease('ID=arch\nPRETTY_NAME=Arch Linux\n')).toBe('Arch Linux');
  });
});

describe('a friend’s screenshot and device info on Windows', () => {
  it('reads the version, model, disk, battery and Start menu apps (never a serial number)', async () => {
    const info = await deviceInfo(pretendSystem({ platform: 'win32' }));
    expect(info).toMatchObject({ os: 'Microsoft Windows 11 Pro (build 26100)', model: 'Dell Inc. XPS 13 9340', disk: { totalGB: 512, freeGB: 200 }, battery: { percent: 64, charging: false, power: 'Battery Power', remaining: '4:10' }, where: 'windows' });
    expect(info.apps).toEqual(['Beluga', 'Visual Studio Code']);
  });
});
