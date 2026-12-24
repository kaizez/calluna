'use strict';

const { publishConfig } = require('./updater/feed');

// Windows x64: NSIS installer plus a portable exe. Unsigned unless
// WIN_CSC_LINK / WIN_CSC_KEY_PASSWORD are set, which electron-builder reads.
module.exports = {
  appId: 'com.calluna.desktop',
  productName: 'Calluna',
  // Names the ZIP from dist:win:zip; the NSIS and portable blocks override it.
  artifactName: 'Calluna-${version}-win-x64.${ext}',
  directories: { output: 'dist', buildResources: 'build' },
  files: [
    'app.js', 'main.js', 'preload.js', 'highlight-preload.js', 'package.json', 'NOTICE', 'LICENSE-NUS',
    'backend/**/*', 'updater/**/*', 'worker/probe.js', 'worker/speech.js', 'renderer/**/*', 'assets/**/*',
  ],
  // PowerShell cannot read a -File script from inside app.asar.
  extraResources: [{ from: 'worker/probe.ps1', to: 'win/probe.ps1' }, { from: 'worker/speech.ps1', to: 'win/speech.ps1' }],
  win: {
    icon: 'build/icon.ico',
    target: [{ target: 'nsis', arch: ['x64'] }, { target: 'portable', arch: ['x64'] }],
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    shortcutName: 'Calluna',
    artifactName: 'Calluna-Setup-${version}.${ext}',
  },
  portable: { artifactName: 'Calluna-Portable-${version}.${ext}' },
  // GitHub Releases feed for electron-updater. null until a repository is set
  // in package.json; then builds embed app-update.yml and write latest.yml.
  publish: publishConfig(require('./package.json')),
};
