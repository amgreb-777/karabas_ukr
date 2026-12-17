import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// Номер збірки: зашивається в код і кладеться у /version.json. Відкрита вкладка періодично
// звіряє їх і показує плашку «Вийшла нова версія», якщо сайт уже оновили.
const BUILD_ID = (process.env.VERCEL_GIT_COMMIT_SHA || 'local').slice(0, 12) + '-' + Date.now().toString(36)

function versionFile(): Plugin {
  return {
    name: 'version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD_ID }) })
    },
  }
}

export default defineConfig(({ command }) => ({
  plugins: [react(), versionFile()],
  define: { __BUILD_ID__: JSON.stringify(command === 'build' ? BUILD_ID : 'dev') },
}))
