// Loads the app's own Kohada asset parser for these scripts. The parser is TypeScript and written
// as an ES module inside a CommonJS package, so Node has to be told which kind of file it is.
// Needs Node 22.15 or newer.

const path = require('path');
const { registerHooks } = require('module');

const APP_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

registerHooks({
  load(url, context, nextLoad) {
    const isParser = url.endsWith('/electron/kohadaParser.ts');
    return nextLoad(url, isParser ? { ...context, format: 'module-typescript' } : context);
  },
});

module.exports = require(path.join(APP_ROOT, 'electron', 'kohadaParser.ts'));
