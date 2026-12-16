// electron-builder configuration for an unpacked Windows build (`npm run dist:dir`).

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'com.precedera.revrec',
  productName: 'Precedera RevRec',
  copyright: 'Copyright © 2026 Precedera',
  directories: { output: 'dist', buildResources: 'build' },
  files: ['out/**/*', 'build/brand/window-icon.png', 'package.json', 'LICENSE', 'NOTICE', '!**/*.map'],
  extraResources: [{ from: 'LICENSE', to: 'LICENSE' }, { from: 'NOTICE', to: 'NOTICE' }],
  asar: true,
  // No auto-update code in the app.
  publish: null,
  win: {
    target: [{ target: 'dir', arch: ['x64'] }],
    icon: 'build/icon.ico',
    signExecutable: false,
  },
};
