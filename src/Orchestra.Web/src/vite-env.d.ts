/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ACA_SUBSCRIPTION_ID?: string
  readonly VITE_ACA_RESOURCE_GROUP?: string
  readonly VITE_ACA_SANDBOX_GROUP?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare const __APP_BUILD_TIME__: string
declare const __GIT_COMMIT_HASH__: string
declare const __GIT_COMMIT_DATE__: string
declare const __DOCKER_IMAGE_ID__: string
