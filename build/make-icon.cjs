// Regenerates build/icon.ico and build/icon.png from the SVGs next to this file.
// Run with:  npm run icon   (uses Electron's own canvas, no extra packages)
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SIZES = [16, 24, 32, 48, 64, 128, 256];
const SMALL_UP_TO = 32; // sizes that use icon-small.svg

// Own profile so this never collides with a running copy of the app.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kohada-icon-'));
app.setPath('userData', profile);

const svgUrl = (name) =>
  'data:image/svg+xml;base64,' + fs.readFileSync(path.join(__dirname, name)).toString('base64');

async function render(win, url, size) {
  const result = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = ${JSON.stringify(url)};
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = ${size};
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, ${size}, ${size});
    return {
      png: canvas.toDataURL('image/png').split(',')[1],
      rgba: Array.from(ctx.getImageData(0, 0, ${size}, ${size}).data),
    };
  })()`);
  return { size, png: Buffer.from(result.png, 'base64'), rgba: result.rgba };
}

// Classic 32-bit DIB entry: header, bottom-up BGRA pixels, then an empty AND mask.
function dib({ size, rgba }) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // colour + mask
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = ((size - 1 - y) * size + x) * 4;
      pixels.set([rgba[from + 2], rgba[from + 1], rgba[from], rgba[from + 3]], (y * size + x) * 4);
    }
  }
  const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size);
  return Buffer.concat([header, pixels, mask]);
}

function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  const datas = images.map((image, i) => {
    const data = image.size >= 256 ? image.png : dib(image);
    const entry = 6 + 16 * i;
    header.writeUInt8(image.size % 256, entry); // 0 means 256
    header.writeUInt8(image.size % 256, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
    return data;
  });
  return Buffer.concat([header, ...datas]);
}

app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false });
    await win.loadURL('about:blank');
    const large = svgUrl('icon.svg');
    const small = svgUrl('icon-small.svg');
    const images = [];
    for (const size of SIZES) {
      images.push(await render(win, size <= SMALL_UP_TO ? small : large, size));
    }
    fs.writeFileSync(path.join(__dirname, 'icon.ico'), ico(images));
    fs.writeFileSync(path.join(__dirname, 'icon.png'), (await render(win, large, 1024)).png);
    console.log('Wrote icon.ico (' + SIZES.join(', ') + ') and icon.png');
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
  }
});
