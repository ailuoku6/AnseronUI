import { PNG } from 'pngjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

export function verify({ width, height, data }) {
  // Look for the two upper blocks at the centre of the physical display.
  // Infer the scale from their width (the guest may be Retina or 1x).
  const cx = Math.floor(width / 2), cy = Math.floor(height / 2);
  const red = (r,g,b) => r > 200 && g < 85 && b < 85;
  const blue = (r,g,b) => b > 200 && r < 85 && g < 85;
  const green = (r,g,b) => r < 80 && g > 95 && g < 165 && b > 35 && b < 100;
  const white = (r,g,b) => Math.min(r,g,b) > 200;
  const matches = (x, y, color) => {
    const i = (y * width + x) * 4;
    return data[i + 3] > 240 && color(data[i], data[i+1], data[i+2]);
  };
  let half = 0;
  while (half < cx && matches(cx + half, cy - 20, blue)) half++;
  assert.ok(half >= 135 && half <= 565, 'Missing blue view or wrong frame width');
  const scale = half / 140;
  assert.ok(cy >= 100 * scale, 'Clipped screenshot');
  function ratio(color, x0, y0, x1, y1) {
    let count = 0, total = 0;
    for (let y = Math.ceil(y0 * scale); y < y1 * scale; y++) {
      for (let x = Math.ceil(x0 * scale); x < x1 * scale; x++) {
        if (matches(cx+x, cy+y, color)) count++;
        total++;
      }
    }
    return count / total;
  }
  const stats = { width, height, scale, red:ratio(red,-135,-95,-5,-5),
    blue:ratio(blue,5,-95,135,-5), green:ratio(green,-135,5,135,95),
    glyphs:ratio(white,-110,1,110,99) };
  assert.ok(stats.red > .96 && stats.blue > .96, 'Incorrect view layout or colors');
  assert.ok(stats.green > .8, 'PatchProps did not render the green background');
  assert.ok(stats.glyphs > .015 && stats.glyphs < .17, 'Missing or unexpected text pixels');
  return stats;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  const result = verify(PNG.sync.read(readFileSync(file)));
  writeFileSync(file + '.json', JSON.stringify(result, null, 2));
  console.log('PASS: native renderer layout, patched background and text pixels', result);
}
