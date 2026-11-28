// Renders assets/brand/logo.svg to the PNGs and the .ico the window, taskbar and tray use (NAME-3).
// Windows can't load SVG icons, so run this once after the logo changes and commit the output:
//   npx electron scripts/brand-icons.mjs
import { app, BrowserWindow } from 'electron';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'assets', 'brand', 'icons');
const svg = readFileSync(path.join(root, 'assets', 'brand', 'logo.svg'), 'utf8');
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

/** An .ico of PNG entries (Windows Vista and later read these). */
function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach(([size, png], i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, e);
    head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(png.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...pngs.map(([, png]) => png)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,<!doctype html><title>icons</title>');
  const urls = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}';
    await img.decode();
    return ${JSON.stringify(SIZES)}.map((s) => {
      const c = document.createElement('canvas');
      c.width = c.height = s;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, s, s);
      return c.toDataURL('image/png');
    });
  })()`);
  mkdirSync(out, { recursive: true });
  const pngs = SIZES.map((s, i) => [s, Buffer.from(urls[i].split(',')[1], 'base64')]);
  for (const [s, png] of pngs) writeFileSync(path.join(out, `marrow-${s}.png`), png);
  writeFileSync(path.join(out, 'marrow.ico'), ico(pngs.filter(([s]) => [16, 20, 24, 32, 40, 48, 64, 256].includes(s))));
  console.log(`wrote ${pngs.length} PNGs and marrow.ico to ${out}`);
  app.exit(0); // quit() waits on the offscreen window and never returns
});
