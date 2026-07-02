# OpenSpec: Experimental AST-Aware Edit Tool

**Status:** Proposed  
**Owner:** Orchestra agent runtime  
**Date:** 2026-07-01

## Summary

Introduce an experimental AST-aware edit tool for the Orchestra agent so structured source files can be edited more safely than the current exact-string replacement approach.

## Problem

The current edit tool in [src/Orchestra.Agent/src/tools/edit.ts](src/Orchestra.Agent/src/tools/edit.ts) is effective for simple replacements, but it is brittle for larger code changes. It depends on exact text matching, cannot reason about syntax, and struggles with refactors or context-sensitive edits.

## Goals

- Improve reliability for code edits in structured files.
- Reduce syntax-breaking edits during autonomous agent runs.
- Preserve the current text-based edit tool as a fallback.
- Keep the new capability experimental and opt-in at first.

## Non-goals

- Full IDE-grade refactoring support.
- Cross-repository semantic rename.
- Immediate replacement of the existing edit workflow.

## Requirements

1. The agent runtime shall expose a new tool for AST-aware edits.
2. The tool shall support a limited set of operations for supported languages, including:
   - replace node text
   - insert before/after a node
   - wrap or unwrap a node
   - rename a simple identifier
3. The tool shall validate edits by reparsing the file after modification.
4. The tool shall return structured errors for unsupported languages, parse failure, ambiguous targets, and invalid edit requests.
5. The tool shall fall back to the existing text edit tool when AST editing is unavailable or unsafe.
6. The tool shall operate only on files that can be parsed successfully in the target language.

## Proposed Interface

The tool should accept a structured request such as:

```json
{
  "path": "src/example.ts",
  "language": "typescript",
  "operation": "replace_function_body",
  "target": { "functionName": "execute" },
  "replacement": "async function execute() { ... }"
}
```

## Supported Languages

Phase 1 should target:

- TypeScript / JavaScript
- Python
- JSON
- C#

## Acceptance Criteria

- A supported file with a parseable target can be edited via the AST-aware tool without introducing syntax errors.
- Unsupported or ambiguous edits return a clear error rather than silently corrupting the file.
- The existing text-based edit tool remains available and works as a fallback.
- The agent can use the new tool without changing the rest of the tool loop.

## Open Questions

- Which parser library is the best fit for the runtime environment?
- Should this be a separate tool or a capability layered into the existing edit tool?
- Which languages should be prioritized first?
