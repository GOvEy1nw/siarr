import { defineConfig } from 'vite'
import fs from 'node:fs'
import path from 'node:path'

// TV packages load index.html from a local file origin. Module scripts and
// crossorigin stylesheets are blocked there before the app even mounts.
// Both Samsung Tizen (Chromium 63+) and LG WebOS (Chromium 53+/68+/87+)
// receive chrome63 compilation + compat shims for rock-solid compatibility.
const platforms = new Set(['webos', 'tizen'])

export default defineConfig(({ mode }) => ({
  publicDir: platforms.has(mode) ? `platforms/${mode}` : false,
  base: './',
  // Vite's preload helper can resolve from the document in this single-script build.
  define: { 'import.meta.url': 'document.baseURI', 'import.meta.resolve': 'undefined' },
  build: {
    ...(platforms.has(mode) && { target: 'chrome63', cssTarget: 'chrome63' }),
    cssCodeSplit: false,
    outDir: platforms.has(mode) ? `build/${mode}` : 'build/packaged',
    modulePreload: false,
    rolldownOptions: { output: { format: 'iife', codeSplitting: false } }
  },
  plugins: [{
    name: 'local-tv-entry',
    closeBundle() {
      if (mode === 'webos') {
        const srcDir = path.resolve(process.cwd(), 'platforms/tizen')
        const outDir = path.resolve(process.cwd(), 'build/webos')
        for (const file of ['compat.js', 'compat.css']) {
          fs.copyFileSync(path.join(srcDir, file), path.join(outDir, file))
        }
      }
    },
    transformIndexHtml(html) {
      let page = html.replace('<script type="module" crossorigin', '<script defer')
        .replace('<link rel="stylesheet" crossorigin', '<link rel="stylesheet"')
      if (!page.includes('<script defer src="./') || page.includes(' crossorigin')) {
        throw new Error('Check the local TV entry against the generated asset tags')
      }
      if (mode === 'tizen') {
        page = page.replace(
          '<meta name="viewport" content="width=device-width,initial-scale=1">',
          '<meta name="viewport" content="width=1920, height=1080, user-scalable=no">'
        )
        page = page.replace(
          '<script defer',
          '<script type="text/javascript" src="$WEBAPIS/webapis/webapis.js"></script>\n    <script defer src="./compat.js"></script>\n    <script defer'
        )
        page = page.replace('</head>', '  <link rel="stylesheet" href="./compat.css">\n  </head>')
      } else if (mode === 'webos') {
        page = page.replace(
          '<script defer',
          '<script defer src="./compat.js"></script>\n    <script defer'
        )
        page = page.replace('</head>', '  <link rel="stylesheet" href="./compat.css">\n  </head>')
      }
      return page
    }
  }]
}))
