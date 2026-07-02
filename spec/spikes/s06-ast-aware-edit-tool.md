# S-06: Experimental AST-Aware Edit Tool

**Date:** 2026-07-01  
**Status:** 🟡 Proposed  
**Owner:** Orchestra agent runtime

---

## Summary

The current agent edit experience is based on exact string replacement in [src/Orchestra.Agent/src/tools/edit.ts](src/Orchestra.Agent/src/tools/edit.ts). That works for small, localized edits, but it is brittle for larger changes, refactors, and language-aware rewrites.

This proposal adds an experimental AST-aware edit tool for the agent that can make safer, more structured edits for common languages such as TypeScript, JavaScript, Python, JSON, and C#.

---

## Problem

The current edit tool has three major weaknesses:

1. It relies on exact text matches, which break when nearby context changes.
2. It cannot reason about syntax, so it may replace text in the wrong place.
3. It is poor at larger transformations such as renaming symbols, inserting methods, or moving blocks.

These failures are expensive in autonomous runs because the agent may loop, fail, or produce partially broken edits.

---

## Goals

- Improve edit reliability for structured source files.
- Make the agent better at targeted code changes without needing full manual patching.
- Preserve the current simple text-edit tool as a fallback.
- Keep the new tool opt-in initially so we can validate behavior before broad rollout.

---

## Non-goals

- Full IDE-style refactoring support.
- Automatic semantic rename across the whole repository.
- Rewriting arbitrary files with perfect formatting in every language.
- Replacing the current `bash`/`write`/`edit` toolbox immediately.

---

## Proposed Capability

Add a new tool, tentatively named `edit_ast`, that accepts a structured edit request and applies it to a file using a parser-backed AST.

### Example shape

```json
{
  "path": "src/Orchestra.Agent/src/tools/edit.ts",
  "language": "typescript",
  "operation": "replace_function_body",
  "target": {
    "functionName": "execute"
  },
  "replacement": "async function execute(...) { ... }"
}
```

### Alternative shape

```json
{
  "path": "src/example.ts",
  "language": "typescript",
  "operation": "insert_after",
  "target": {
    "nodeType": "classDeclaration",
    "name": "Widget"
  },
  "insertion": "\n  public foo() {}"
}
```

---

## Supported Languages

Phase 1 should focus on:

- TypeScript / JavaScript
- Python
- JSON
- C#

Support may expand later based on parser quality and runtime cost.

---

## Design Principles

1. **Parser-first, fallback-friendly**  
   If parsing fails, the tool should fail safely and suggest a fallback to the existing text edit tool.

2. **Minimal, explicit operations**  
   Start with a few high-value operations such as:
   - replace node text
   - insert after/before node
   - wrap/unwrap node
   - rename identifier

3. **Preserve formatting where possible**  
   The tool should avoid corrupting whitespace or introducing style churn unless requested.

4. **Safe-by-default**  
   The tool should require a parseable target region and should reject ambiguous edits.

---

## Implementation Sketch

### Runtime

- Use a parser library in the agent runtime (for example Tree-sitter or language-specific parsers via a Node package).
- Keep the tool in [src/Orchestra.Agent/src/tools](src/Orchestra.Agent/src/tools) alongside the existing tools.
- Expose the tool through the same tool loop used by the current agent session.

### Flow

1. Read the file.
2. Parse it into an AST.
3. Resolve the requested edit target.
4. Apply the edit.
5. Re-parse the updated file.
6. Write the file back only if validation succeeds.

### Validation

- Re-parse after the edit.
- If syntax is invalid, abort and return the parse error.
- Optionally run a formatter or linter if the language/toolchain is available.

---

## Safety and Failure Modes

The tool should return structured errors for:

- unsupported language
- parse failure
- ambiguous target selection
- invalid replacement structure
- syntax-invalid output

When the tool cannot apply the requested change safely, it should return a clear error instead of silently falling back to a risky text replacement.

---

## Agent Integration

The agent should use this tool when:

- the request is clearly a code edit in a supported language
- the target is a structurally identifiable code element
- the change is bounded and local

The agent should fall back to the existing `edit` or `write` tool when:

- parsing is unavailable
- the change spans multiple unrelated regions
- the requested operation is not supported yet

---

## Rollout Plan

### Phase 0 — Prototype
- Add the tool behind an experimental flag.
- Support only a small set of operations.
- Capture examples of successful and failed edits.

### Phase 1 — Evaluation
- Compare AST-aware edits against the current string-based tool on a small benchmark set.
- Measure success rate, syntax breakage, and edit latency.

### Phase 2 — Gradual Adoption
- Enable it by default for supported languages if the evaluation is positive.
- Keep the old tool available as a fallback.

---

## Open Questions

- Which parser stack is the best fit for the runtime and deployment environment?
- Should this be a separate tool or a capability layered into the existing `edit` tool?
- Which languages should be prioritized first?
- Should the tool expose a more generic “apply edit script” interface rather than a fixed operation list?
