/**
 * Token resolution for Azure Foundry, mirroring @nquandt/pi-azure-foundry and
 * Orchestra.Cli's auth.ts: api-key mode returns a static key; azure-identity
 * mode uses DefaultAzureCredential against the ai.azure.com/.default scope,
 * caching the token and refreshing ~5 minutes before expiry.
 */
import { DefaultAzureCredential } from "@azure/identity";
import type { FoundryAuth } from "../config/foundry-config.js";

const AZURE_AI_SCOPE = "https://ai.azure.com/.default";
const EXPIRY_BUFFER_MS = 5 * 60 * 1000;

let cachedToken: { token: string; expiresOnTimestamp: number } | null = null;
let credential: DefaultAzureCredential | null = null;

async function getIdentityToken(): Promise<string> {
  const now = Date.now();
  if (cachedToken && cachedToken.expiresOnTimestamp - now > EXPIRY_BUFFER_MS) {
    return cachedToken.token;
  }
  credential ??= new DefaultAzureCredential();
  const result = await credential.getToken(AZURE_AI_SCOPE);
  if (!result) throw new Error("[Azure Foundry] Failed to acquire identity token");
  cachedToken = { token: result.token, expiresOnTimestamp: result.expiresOnTimestamp };
  return cachedToken.token;
}

export function makeTokenGetter(auth: FoundryAuth): () => Promise<string> {
  if (auth.type === "api-key") {
    return () => Promise.resolve(auth.apiKey);
  }
  return getIdentityToken;
}
