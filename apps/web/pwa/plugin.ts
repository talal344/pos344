import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

export function pwaShell(): Plugin {
  return {
    name: 'pos-pro-pwa-shell',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const files = Object.values(bundle)
        .filter(({ fileName }) => fileName === 'index.html' || fileName.startsWith('assets/'))
        .sort((first, second) => first.fileName.localeCompare(second.fileName));
      const version = createHash('sha256');
      for (const file of files) {
        version.update(file.fileName).update(file.type === 'chunk' ? file.code : file.source);
      }
      for (const name of ['manifest.webmanifest', 'icon.svg']) {
        version.update(readFileSync(new URL(`../public/${name}`, import.meta.url)));
      }
      const worker = readFileSync(new URL('./sw.js', import.meta.url), 'utf8');
      version.update(worker);
      const shellFiles = [...files.map(({ fileName }) => fileName), 'manifest.webmanifest', 'icon.svg'];
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: `const CACHE = 'pos-pro-shell-${version.digest('hex').slice(0, 20)}';\n`
          + `const FILES = ${JSON.stringify(shellFiles)};\n` + worker,
      });
    },
  };
}
