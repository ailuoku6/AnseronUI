import { preview } from 'vite';
import { webkit } from 'playwright';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';

if (!process.argv[2]) throw new Error('Pass the directory of the built switch test app');
const server = await preview({ root: resolve(process.argv[2]), configFile: false,
  build: { outDir: 'dist/web' }, preview: { host: '127.0.0.1', port: 0, open: false } });
let browser;
try {
  browser = await webkit.launch();
  const page = await browser.newPage({ viewport: { width: 393, height: 852 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/');
  const button = name => page.getByText(name, { exact: true }).click();
  const label = name => page.getByText(name, { exact: true }).waitFor();
  const control = page.locator('input[type="checkbox"]');
  await label('已关闭 · 事件 0');
  assert.equal(await control.isChecked(), false);
  await button('切换属性');
  await label('已打开 · 事件 0');
  assert.equal(await control.isChecked(), true);
  await button('读取原生值');
  await label('原生值开');
  await control.click();
  await label('已关闭 · 事件 1');
  await button('读取原生值');
  await label('原生值关');
  const first = await control.elementHandle();
  await button('卸载');
  await control.waitFor({ state: 'detached' });
  await button('读取原生值');
  await label('已卸载');
  await button('挂载');
  await control.waitFor();
  await first.evaluate(element => element.dispatchEvent(new Event('change')));
  await control.click();
  await label('已打开 · 事件 2');
  await button('读取原生值');
  await label('原生值开');
  assert.deepEqual(errors, []);
  console.log('WebKit npm switch passed: props, change, ref, unmount, remount');
} finally {
  await browser?.close();
  await server.close();
}
