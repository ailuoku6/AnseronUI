import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const app = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(readFileSync(resolve(app, 'anseronui.config.json'), 'utf8'));
const sdk = resolve(app, config.app.framework);
const { checkCore } = await import(pathToFileURL(resolve(sdk, 'scripts/hosts/ios/check-core.mjs')));
checkCore(app);
