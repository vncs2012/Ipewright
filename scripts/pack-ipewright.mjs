#!/usr/bin/env node
/**
 * Builds and packs Ipewright packages (playwright-core, playwright, playwright-test)
 * into local .tgz tarballs for drop-in installation in external Node.js projects.
 *
 * Usage:
 *   node scripts/pack-ipewright.mjs
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = path.join(rootDir, 'dist-tarballs');
fs.mkdirSync(outDir, { recursive: true });

const packages = ['playwright-core', 'playwright', 'playwright-test'];
const tarballs = [];

for (const pkg of packages) {
  const pkgDir = path.join(rootDir, 'packages', pkg);
  const output = execSync(`npm pack --pack-destination "${outDir}"`, {
    cwd: pkgDir,
    encoding: 'utf-8',
  }).trim();
  const filename = output.split('\n').pop().trim();
  tarballs.push(path.join(outDir, filename));
}

console.log('Packed Ipewright tarballs:');
for (const file of tarballs)
  console.log(`  - ${file}`);
console.log('\nInstall as drop-in in another project:');
console.log(`  npm i -D ${tarballs.map(f => `"${f}"`).join(' ')}`);
