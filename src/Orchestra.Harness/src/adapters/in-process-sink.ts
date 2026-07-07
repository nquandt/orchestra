import type { HarnessEvent, HarnessSink } from "../types.js";

/** Collects harness events in memory for local sessions / tests. */
export class InProcessHarnessSink implements HarnessSink {
  private handlers = new Set<(event: HarnessEvent) => void>();
  readonly events: HarnessEvent[] = [];

  subscribe(handler: (event: HarnessEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async emit(event: HarnessEvent): Promise<void> {
    this.events.push(event);
    for (const handler of this.handlers) {
      handler(event);
    }
  }
}
