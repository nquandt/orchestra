/** Shared types for the Orchestra CLI. */

/** Resolved runtime configuration (env + global flags). */
export interface Config {
  apiUrl: string;
  token: string;
  jobId: string;
  taskId: string;
  projectId: string;
  role: string;
}

/** Options for an API request. */
export interface RequestOpts {
  method?: string;
  body?: unknown;
  token?: string;
  query?: Record<string, string | number | undefined | null>;
}

/** Options for the output formatter. */
export interface PrintOpts {
  format?: string;
  columns?: string[];
  headers?: Record<string, string>;
}

/** MSAL/auth config served by the API's anonymous /api/auth/config endpoint. */
export interface AuthConfig {
  clientId: string;
  tenantId: string;
  scopes: string[];
}

export type TokenSource = "explicit" | "orca-login" | "azure-credential" | null;
