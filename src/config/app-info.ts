import { readFileSync } from 'node:fs';

interface PackageJson {
  name: string;
  version: string;
}

// package.json is two folders up from both src/config (dev, tests) and dist/config (build),
// so this one path works everywhere.
const packageJson = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as PackageJson;

export const APP_NAME = packageJson.name;
export const APP_VERSION = packageJson.version;
