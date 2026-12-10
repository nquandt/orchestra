// @orchestra/entra: the check of Entra access tokens, shared by the sand control plane and orchestra-control.
// No DOM, no service internals: it depends on jose only.
export * from "./verify.ts";
