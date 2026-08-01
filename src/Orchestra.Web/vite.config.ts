import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { execSync } from 'child_process'

let gitCommitHash = 'unknown'
let gitCommitDate = 'unknown'

try {
  gitCommitHash = execSync('git rev-parse --short HEAD').toString().trim()
  gitCommitDate = execSync('git log -1 --format=%ai').toString().trim()
} catch (error) {
  // Git not available or not a git repo
  console.warn('Could not get git commit info:', error instanceof Error ? error.message : String(error))
}

const dockerImageId = process.env.DOCKER_IMAGE_ID || process.env.IMAGE_ID || 'unknown'

export default defineConfig({
  define: {
    __APP_BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __GIT_COMMIT_HASH__: JSON.stringify(gitCommitHash),
    __GIT_COMMIT_DATE__: JSON.stringify(gitCommitDate),
    __DOCKER_IMAGE_ID__: JSON.stringify(dockerImageId),
  },
  plugins: [react(), tailwindcss()],
  build: {
    rolldownOptions: {
      output: {
        advancedChunks: {
          groups: [
            // The chat stack (assistant-ui + the markdown pipeline) is shared by
            // exactly two lazy routes — the session and job detail views — which
            // is enough for the bundler to hoist it into the entry chunk, where
            // it would load on the sessions *list* page and on every other route
            // that will never render a transcript. Naming it keeps it a separate
            // chunk that arrives with the pages that actually need it.
            {
              name: 'transcript',
              test: /node_modules[\\/](@assistant-ui|assistant-stream|react-markdown|remark-|mdast-|micromark|unist-|vfile|hast-|unified|devlop|decode-named|character-entities|property-information|space-separated|comma-separated|trim-lines|zwitch|longest-streak|ccount|markdown-table|escape-string-regexp|bail|is-plain-obj|extend)/,
            },
            // MSAL is dead weight on the local stack and is only reachable in a
            // deployed environment, but it is imported during bootstrap so it
            // cannot be lazy. Splitting it at least keeps it cacheable across
            // application deploys, since it changes far less often than our code.
            { name: 'msal', test: /node_modules[\\/]@azure[\\/]msal/ },
          ],
        },
      },
    },
  },
  server: {
    port: parseInt(process.env.PORT || '5173'),
    host: true,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: process.env.services__api__https__0 || process.env.services__api__http__0 || 'http://localhost:5013',
        changeOrigin: true,
        secure: false,
      },
    },
  },
})
