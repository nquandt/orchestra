import type { ModelInfo } from "../types.js";

/** Default model used by ScriptedProvider and scenario tests. */
export const TEST_MODEL: ModelInfo = {
  id: "test-model",
  name: "test-model",
  publisher: "Test",
  contextWindow: 128_000,
  maxTokens: 4096,
};
