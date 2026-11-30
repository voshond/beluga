/** Stands in for @openuidev/devtools (vite.config.ts): its inspector loads from a CDN, never in Beluga. */
export const OpenUIDevtools = (): null => null;
export const mountOpenUIDevtoolsFromCdn = (): (() => void) => () => undefined;
