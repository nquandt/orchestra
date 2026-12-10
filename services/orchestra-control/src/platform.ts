/**
 * Orchestra on the platform dashboard (platform ADR 0009, nquandt/platform `dashboard/README.md`).
 *
 * The dashboard dials this service over iroh (ALPN `platform/status/1`) while a person looks at it, and only while
 * the service is awake: the status does not keep Orchestra from scaling to zero. It is optional: without
 * PLATFORM_STATUS_KEY and PLATFORM_DASHBOARD_IDS, or without the optional package `@number0/iroh`, it is off and
 * nothing else changes. It never throws, and the start does not wait for it.
 *
 * The checks report only what Orchestra already knows. They never call Sand: that call would wake Sand.
 */
import { API_VERSION, REQUIRES, VERSION } from "./app.ts";
import { startStatusResponder, type Check, type StatusResponder } from "./vendor/platform-status.ts";

export interface PlatformStatusSources {
  /** The local store: `OrchestraStore.ping()`. */
  ping: () => Promise<boolean>;
  /** With a replica: the state of the handoff. */
  handoff?: () => { ready: boolean; role: string };
}

/** The checks of the status reply. */
export async function platformChecks(sources: PlatformStatusSources): Promise<Check[]> {
  const checks: Check[] = [];
  let ok = false;
  try {
    ok = await sources.ping();
  } catch {
    ok = false;
  }
  checks.push(ok ? { name: "store", state: "ok" } : { name: "store", state: "fail", detail: "the database does not answer" });
  const handoff = sources.handoff?.();
  if (handoff) {
    checks.push(
      handoff.ready
        ? { name: "replica", state: "ok", detail: `this instance is the ${handoff.role}` }
        : { name: "replica", state: "warn", detail: `not ready (${handoff.role})` },
    );
  }
  return checks;
}

export function startPlatformStatus(
  sources: PlatformStatusSources,
  options: { env?: Record<string, string | undefined>; log?: (line: string) => void; loadIroh?: () => Promise<unknown> } = {},
): StatusResponder {
  return startStatusResponder({
    product: "orchestra",
    version: VERSION,
    api: API_VERSION,
    requires: REQUIRES,
    checks: () => platformChecks(sources),
    ...options,
  });
}
