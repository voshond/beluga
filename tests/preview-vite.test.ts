import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tailwindEntry } from '../src/preview/project.js';

let root: string;

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'beluga-vite-'));
  for (const dir of ['src/styles', 'node_modules/tailwindcss']) mkdirSync(path.join(root, dir), { recursive: true });
  for (const [file, text] of Object.entries({
    'src/styles/index.css': '@import "./tailwind.css";\n@import "./font.css";\n',
    'src/styles/tailwind.css': '@import "tailwindcss";\n',
    'src/styles/font.css': 'body { font-family: sans-serif }\n',
    'node_modules/tailwindcss/package.json': '{"name":"tailwindcss","version":"4.1.0"}',
  })) writeFileSync(path.join(root, file), text);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("A Tailwind project's stylesheet in a preview", () => {
  it('is found through the files it imports', () => {
    expect(tailwindEntry(root)).toBe(path.join(root, 'src', 'styles', 'index.css'));
  });
});
