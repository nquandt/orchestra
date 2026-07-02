# OpenSpec: Replace Grep with ripgrep

**Status:** Proposed  
**Owner:** Orchestra agent runtime  
**Date:** 2026-07-01

## Summary

Evaluate replacing the current grep-based search tool with ripgrep in a future iteration of the Orchestra agent runtime.

## Problem

The current search experience is functional but limited. A more capable search tool would improve agent performance for large repositories, make search more ergonomic, and reduce the need for shell-based fallback commands.

## Goals

- Improve repository search speed and reliability.
- Provide richer search capabilities for agent-driven exploration.
- Preserve a simple, consistent search tool interface for the agent.

## Non-goals

- Immediate replacement of all existing search behavior.
- Full integration with every shell workflow in the first pass.
- Replacing other search tools outside the agent runtime.

## Requirements

1. The agent runtime shall support a search tool that can be backed by ripgrep in the future.
2. The tool shall expose a simple interface for pattern matching and file filtering.
3. The tool shall support common ripgrep capabilities such as:
   - regex search
   - file globs
   - case-insensitive search
   - hidden-file search options
4. The tool shall remain available even if ripgrep is not installed, with a graceful fallback.
5. The tool shall preserve compatibility with the existing agent tool loop and event model.

## Proposed Interface

```json
{
  "pattern": "function\s+execute",
  "path": "src",
  "glob": "**/*.{ts,js}",
  "caseInsensitive": true
}
```

## Acceptance Criteria

- The search tool can return matches using ripgrep when available.
- The agent can still use the search tool when ripgrep is not installed.
- The interface remains stable enough for the agent to use it without special-case scripting.
- Search results are returned in a structured form that can be consumed by the existing tool loop.

## Open Questions

- Should ripgrep be a hard dependency or an optional runtime capability?
- Should this replace the current grep tool directly, or be introduced as a new tool first?
- How should we handle behavior differences between grep and ripgrep for agent compatibility?
