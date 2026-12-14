// Copies the non-TypeScript runtime files that tsc does not emit into dist/: the password deny list and the
// report assets (the two Inter faces with their licence, and the logo mark the PDF header draws).
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
for (const rel of [
  'auth/common-passwords.txt',
  'reports/assets/fonts/Inter-Regular.ttf',
  'reports/assets/fonts/Inter-SemiBold.ttf',
  'reports/assets/fonts/OFL.txt',
  'reports/assets/logo-qtech-mark.png',
]) {
  const to = join(root, 'dist', rel);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(join(root, 'src', rel), to);
}
