/**
 * Sign-in of people. Two modes:
 * - `entra` (default): an Entra access token for the Orchestra API audience (the personal-tenant `Orchestra` app
 *   registration; its ids come from the deploy profile). The check is the shared @orchestra/entra verifier, the same code
 *   as sand's control plane. Only the admitted object IDs (ORCHESTRA_ALLOWED_USERS) get in, as in sand.
 * - `dev`: a local test only. The token "dev:<user id>" signs in as that user. Off by default; the service refuses to
 *   start in this mode when ORCHESTRA_PRODUCTION is set (config.ts).
 */
import { EntraVerifier, IdentityError, type EntraSettings } from "@orchestra/entra";
import { DEV_TOKEN_PREFIX, UserId } from "@orchestra/orchestra-contract";
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import type { Caller } from "./store.ts";

export class AuthError extends Error {}

export interface Authenticator {
  readonly mode: "entra" | "dev";
  /** The caller of a bearer token. Throws AuthError when the token is not valid or the person is not admitted. */
  authenticate(token: string): Promise<Caller>;
}

/** The tenant of the dev sign-in. */
export const DEV_TENANT = "dev";

export class DevAuth implements Authenticator {
  readonly mode = "dev" as const;
  async authenticate(token: string): Promise<Caller> {
    if (!token.startsWith(DEV_TOKEN_PREFIX)) throw new AuthError("the dev sign-in takes a token dev:<user id>");
    const id = token.slice(DEV_TOKEN_PREFIX.length);
    if (!UserId.safeParse(id).success) throw new AuthError("the dev user id is not valid");
    return { id, tenant: DEV_TENANT, login: `${id}@dev.local` };
  }
}

export class EntraAuth implements Authenticator {
  readonly mode = "entra" as const;
  private readonly verifier: EntraVerifier;

  constructor(
    readonly settings: EntraSettings,
    private readonly allowed: ReadonlySet<string>,
    keys?: JWTVerifyGetKey,
  ) {
    this.verifier = new EntraVerifier(settings, keys);
  }

  async authenticate(token: string): Promise<Caller> {
    let user;
    try {
      user = await this.verifier.verify(token);
    } catch (error) {
      throw new AuthError(error instanceof IdentityError ? error.message : "the token is not valid");
    }
    if (!this.allowed.has(user.id.toLowerCase())) throw new AuthError("this person is not admitted to Orchestra");
    return { id: user.id.toLowerCase(), tenant: user.tenant, login: user.login };
  }
}

/** The app role that Sand's managed identity must have on the relay audience app registration. */
export const SAND_RELAY_ROLE = "Orchestra.SandRelay";

export interface SandRelaySettings {
  /** The tenant of Sand's managed identity and of the audience app registration. */
  tenantId: string;
  /** The audience of the relay token: the application ID (or its `api://` URI) of the app registration with the role. */
  audience: string;
  /** The application (client) ID of Sand's managed identity: the `appid` / `azp` of the token. */
  callerAppId: string;
}

/**
 * An app-only token (no person in it). Entra sends `idtyp` only as an optional claim of the resource app, and the
 * Orchestra API app does not have to configure it: with no `idtyp`, an app token has no `scp` and its `oid` is its `sub`
 * (the token of a managed identity, for example). A token with `idtyp` is judged by it alone. The same rule as
 * Switchboard's relay sign-in.
 */
export function isAppToken(claims: JWTPayload): boolean {
  if (claims.idtyp !== undefined) return claims.idtyp === "app";
  if (claims.scp !== undefined) return false;
  return typeof claims.oid === "string" && claims.oid === claims.sub;
}

/**
 * The service sign-in of the Sand relay (`POST /sand-relay/mcp`). Sand calls with an app-only Entra token of its managed
 * identity: the configured tenant, aud = the relay audience, appid/azp = Sand's identity, an app token (`isAppToken`), and the app role
 * Orchestra.SandRelay. The token names no person; the person is x-sand-user, checked against ORCHESTRA_ALLOWED_USERS.
 * This token has no `scp`, so the person sign-in (EntraVerifier) refuses it on /v1.
 */
export class SandRelayAuth {
  private readonly keys: JWTVerifyGetKey;
  private readonly audiences: string[];

  constructor(
    readonly settings: SandRelaySettings,
    /** The admitted people (lower case), or null for no list (the dev sign-in). */
    private readonly allowed: ReadonlySet<string> | null,
    keys?: JWTVerifyGetKey,
  ) {
    this.keys = keys ?? createRemoteJWKSet(new URL(`https://login.microsoftonline.com/${settings.tenantId}/discovery/v2.0/keys`));
    const bare = settings.audience.replace(/^api:\/\//, "");
    this.audiences = [...new Set([settings.audience, bare, `api://${bare}`])];
  }

  /** Throws AuthError when the token is not a relay token of Sand. */
  async verify(token: string): Promise<void> {
    const { tenantId, callerAppId } = this.settings;
    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.keys, {
        issuer: [`https://login.microsoftonline.com/${tenantId}/v2.0`, `https://sts.windows.net/${tenantId}/`],
        audience: this.audiences,
      }));
    } catch (error) {
      throw new AuthError(`the relay token is not valid: ${error instanceof Error ? error.message : "unknown error"}`);
    }
    if (payload.tid !== tenantId) throw new AuthError("the relay token is from a different tenant");
    const app = typeof payload.azp === "string" ? payload.azp : typeof payload.appid === "string" ? payload.appid : null;
    if (!app || app.toLowerCase() !== callerAppId.toLowerCase()) throw new AuthError("the relay token is not from Sand");
    if (!isAppToken(payload)) throw new AuthError("the relay token is not an app token");
    const roles = Array.isArray(payload.roles) ? payload.roles : [];
    if (!roles.includes(SAND_RELAY_ROLE)) throw new AuthError(`the relay token does not have the role ${SAND_RELAY_ROLE}`);
  }

  /** True when the person of x-sand-user is admitted to Orchestra. */
  personAllowed(id: string): boolean {
    return this.allowed === null || this.allowed.has(id.toLowerCase());
  }
}
