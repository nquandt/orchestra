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
