import { useEffect } from 'react';
import { appInvoke, inShell, native } from './boot-mode.js';
import { keyPlatform } from './shortcuts-model.js';

export const ownTitleBar = (): boolean => inShell() && keyPlatform() === 'linux';

export const nativeMenuBar = (): boolean => native('appMenu') && !ownTitleBar();

export const useOwnTitleBar = (): void => {
  useEffect(() => {
    if (!ownTitleBar()) return;
    document.documentElement.dataset.frame = 'own';
    void appInvoke('own_title_bar').catch(() => undefined);
  }, []);
};
