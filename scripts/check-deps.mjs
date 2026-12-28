import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..');

const ALLOWLIST = {
  root: {
    packageJson: resolve(REPO_ROOT, 'package.json'),
    npmrc: resolve(REPO_ROOT, '.npmrc'),
    dependencies: new Set(['hono', 'zod']),
    devDependencies: new Set([
      'typescript',
      '@cloudflare/workers-types',
      'wrangler',
      '@types/node',
    ]),
  },
  web: {
    packageJson: resolve(REPO_ROOT, 'web/package.json'),
    npmrc: resolve(REPO_ROOT, 'web/.npmrc'),
    dependencies: new Set(['next', 'react', 'react-dom']),
    devDependencies: new Set([
      'typescript',
      '@types/node',
      '@types/react',
      '@types/react-dom',
    ]),
  },
  server: {
    packageJson: resolve(REPO_ROOT, 'server/package.json'),
    npmrc: resolve(REPO_ROOT, 'server/.npmrc'),
    dependencies: new Set(['@evex-dev/linejs', 'qrcode']),
    devDependencies: new Set(),
  },
};

const EXACT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const errors = [];

function checkNpmrc(label, filePath) {
  if (!existsSync(filePath)) {
    errors.push(`[${label}] Missing ${filePath}`);
    return;
  }
  const content = readFileSync(filePath, 'utf8');
  if (!/^ignore-scripts=true$/m.test(content)) {
    errors.push(`[${label}] .npmrc must contain ignore-scripts=true`);
  }
  if (!/^save-exact=true$/m.test(content)) {
    errors.push(`[${label}] .npmrc must contain save-exact=true`);
  }
}

function checkDepMap(label, section, deps, allowed) {
  if (!deps || typeof deps !== 'object') return;
  for (const [pkg, version] of Object.entries(deps)) {
    if (!allowed.has(pkg)) {
      errors.push(`[${label}] Unapproved package in ${section}: ${pkg}`);
    }
    if (typeof version !== 'string' || !EXACT_SEMVER.test(version)) {
      errors.push(
        `[${label}] Non-exact version for ${pkg} in ${section}: "${String(version)}" (must pin exact semver without ^ or ~)`
      );
    }
  }
}

// The secondary bot in server/ is checked on its own, by `npm run test:server`.
const checked = process.argv[2] ? [process.argv[2]] : ['root', 'web'];
for (const label of checked) {
  if (!Object.prototype.hasOwnProperty.call(ALLOWLIST, label)) {
    errors.push(
      `Unknown target "${label}" (expected one of: ${Object.keys(ALLOWLIST).join(', ')})`
    );
    continue;
  }
  const config = ALLOWLIST[label];
  checkNpmrc(label, config.npmrc);
  if (!existsSync(config.packageJson)) {
    errors.push(`[${label}] Missing ${config.packageJson}`);
    continue;
  }
  const pkg = JSON.parse(readFileSync(config.packageJson, 'utf8'));
  checkDepMap(label, 'dependencies', pkg.dependencies, config.dependencies);
  checkDepMap(label, 'devDependencies', pkg.devDependencies, config.devDependencies);
  if (pkg.optionalDependencies && Object.keys(pkg.optionalDependencies).length > 0) {
    errors.push(`[${label}] optionalDependencies are not allowed`);
  }
}

if (errors.length > 0) {
  console.error('Dependency & supply-chain check FAILED:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(`Dependency & supply-chain check PASS: ${checked.join(' and ')} pinned, with ignore-scripts=true.`);
