#!/usr/bin/env node
/**
 * Stages and publishes Ipewright packages to npmjs.com (or packs tarballs)
 * without renaming packages inside the monorepo.
 *
 * Package names default to:
 *   - ipewright-core
 *   - ipewright
 *   - ipewright-test
 *
 * Usage:
 *   node scripts/publish-npm.mjs --version 0.1.0 --dry-run
 *   node scripts/publish-npm.mjs --version 0.1.0
 *   node scripts/publish-npm.mjs --version 0.1.0 --scope @vncs2012
 *   node scripts/publish-npm.mjs --version 0.1.0 --pack-only
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function parseArgs(argv) {
  const args = { version: '', scope: '', dryRun: false, packOnly: false, githubRelease: false, tag: 'latest', outDir: path.join(rootDir, 'dist-tarballs') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--version' && argv[i + 1]) args.version = argv[++i].replace(/^v/, '');
    else if (a === '--scope' && argv[i + 1]) args.scope = argv[++i];
    else if (a === '--tag' && argv[i + 1]) args.tag = argv[++i];
    else if (a === '--out-dir' && argv[i + 1]) args.outDir = path.resolve(argv[++i]);
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--pack-only') args.packOnly = true;
    else if (a === '--github-release') args.githubRelease = true;
  }
  if (!args.version) {
    console.error('Missing required --version <semver> (example: --version 0.1.0)');
    process.exit(1);
  }
  if (args.scope && !args.scope.startsWith('@'))
    args.scope = `@${args.scope}`;
  return args;
}

function pkgName(scope, base) {
  return scope ? `${scope}/${base}` : base;
}

function copyDir(src, dst) {
  fs.cpSync(src, dst, {
    recursive: true,
    filter: p => {
      const base = path.basename(p);
      return base !== 'src' && base !== 'node_modules' && base !== '.DS_Store';
    },
  });
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const coreName = pkgName(opts.scope, 'ipewright-core');
  const pwName = pkgName(opts.scope, 'ipewright');
  const testName = pkgName(opts.scope, 'ipewright-test');

  const releaseBase = `https://github.com/vncs2012/Ipewright/releases/download/v${opts.version}`;
  const coreDep = opts.githubRelease ? `${releaseBase}/ipewright-core-${opts.version}.tgz` : `npm:${coreName}@${opts.version}`;
  const pwDep = opts.githubRelease ? `${releaseBase}/ipewright-${opts.version}.tgz` : `npm:${pwName}@${opts.version}`;

  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ipewright-publish-'));
  const specs = [
    {
      srcDir: path.join(rootDir, 'packages', 'playwright-core'),
      stageDir: path.join(stagingRoot, 'ipewright-core'),
      name: coreName,
      description: 'Ipewright browser automation core — high-speed Playwright fork with deterministic CDP reset and context pooling',
      deps: {},
    },
    {
      srcDir: path.join(rootDir, 'packages', 'playwright'),
      stageDir: path.join(stagingRoot, 'ipewright'),
      name: pwName,
      description: 'Ipewright browser automation and test runner — high-speed Playwright fork',
      deps: { 'playwright-core': coreDep },
    },
    {
      srcDir: path.join(rootDir, 'packages', 'playwright-test'),
      stageDir: path.join(stagingRoot, 'ipewright-test'),
      name: testName,
      description: 'Ipewright test runner drop-in replacement for @playwright/test',
      deps: { 'playwright': pwDep },
    },
  ];

  try {
    if (opts.packOnly)
      fs.mkdirSync(opts.outDir, { recursive: true });

    for (const spec of specs) {
      copyDir(spec.srcDir, spec.stageDir);
      // Include root README and LICENSE in each published package
      for (const docFile of ['README.md', 'LICENSE']) {
        const srcDoc = path.join(rootDir, docFile);
        if (fs.existsSync(srcDoc))
          fs.copyFileSync(srcDoc, path.join(spec.stageDir, docFile));
      }

      const pkgJsonPath = path.join(spec.stageDir, 'package.json');
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));
      pkg.name = spec.name;
      pkg.version = opts.version;
      pkg.description = spec.description;
      pkg.repository = { type: 'git', url: 'git+https://github.com/vncs2012/Ipewright.git' };
      pkg.homepage = 'https://github.com/vncs2012/Ipewright#readme';
      pkg.bugs = { url: 'https://github.com/vncs2012/Ipewright/issues' };
      if (Object.keys(spec.deps).length > 0)
        pkg.dependencies = { ...pkg.dependencies, ...spec.deps };
      fs.writeFileSync(pkgJsonPath, JSON.stringify(pkg, null, 2) + '\n');

      if (opts.packOnly) {
        const out = execSync(`npm pack --pack-destination "${opts.outDir}"`, {
          cwd: spec.stageDir,
          encoding: 'utf-8',
        }).trim();
        console.log(`Packed ${spec.name}@${opts.version} -> ${out.split('\n').pop()}`);
      } else {
        const dryFlag = opts.dryRun ? ' --dry-run' : '';
        console.log(`\n=== Publishing ${spec.name}@${opts.version}${dryFlag} ===`);
        execSync(`npm publish --access public --tag ${opts.tag}${dryFlag}`, {
          cwd: spec.stageDir,
          stdio: 'inherit',
        });
      }
    }

    console.log('\nDone! Install as drop-in in any Node.js project:');
    console.log(`  npm i -D @playwright/test@npm:${testName}@${opts.version}`);
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}

main();
