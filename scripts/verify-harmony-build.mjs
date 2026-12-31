// Keep the API 21 probe on the same compiler and runtime units as the app build.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileHarmonyLibrary } from './harmony-library.mjs';

const [profileArg, outArg] = process.argv.slice(2);
if (!profileArg || !outArg) throw new Error('Usage: node scripts/verify-harmony-build.mjs PROFILE OUT');
const sdk = process.env.HARMONY_NATIVE_SDK ?? '/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/native';
const metadata = JSON.parse(readFileSync(join(sdk, 'oh-uni-package.json'), 'utf8'));
if (Number(metadata.apiVersion) !== 21) throw new Error('This verification lane requires the API 21 native SDK');
compileHarmonyLibrary(profileArg, outArg);
