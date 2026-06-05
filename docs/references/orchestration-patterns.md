# AI Agent Orchestration Patterns — Reference

> **Source:** [Microsoft Azure Architecture Center — AI Agent Orchestration Patterns](https://learn.microsoft.com/en-us/azure/architecture/ai-ml/guide/ai-agent-design-patterns)
> **Archived:** 2026-06-04

## Why This Matters for Orchestra

This article provides a taxonomy of multi-agent orchestration patterns that directly maps to the kinds of workloads Orchestra will coordinate. It should inform our architecture decisions and help us name the patterns we implement.

## Pattern Summary

| Pattern | Coordination | Routing | Best For |
|---|---|---|---|
| **Sequential** | Linear pipeline — each agent processes previous output | Deterministic, predefined | Step-by-step refinement with clear stage dependencies |
| **Concurrent** | Parallel — agents work independently on same input | Deterministic or dynamic | Independent analysis from multiple perspectives; latency-sensitive |
| **Group Chat** | Conversational — agents contribute to shared thread | Chat manager controls turns | Consensus-building, brainstorming, maker-checker validation |
| **Handoff** | Dynamic delegation — one active agent at a time | Agents decide when to transfer | Tasks where the right specialist emerges during processing |
| **Magentic** | Plan-build-execute — manager builds/adapts a task ledger | Manager assigns/reorders dynamically | Open-ended problems without predetermined solution path |

## Complexity Spectrum (Start Simple)

1. **Direct model call** — single LLM call, no agent logic
2. **Single agent with tools** — one agent reasoning over tools/APIs
3. **Multiagent orchestration** — multiple specialized agents coordinating

> *"Use the lowest level of complexity that reliably meets your requirements."*

## Key Implementation Considerations

- **Context & state management** — monitor context window growth; use compaction between agents
- **Reliability** — timeouts, retries, circuit breakers, checkpoint/resume
- **Security** — least privilege, auth between agents, content safety guardrails
- **Cost** — match model size to task complexity per agent; monitor token usage
- **Observability** — instrument all handoffs; use scoring rubrics for testing (not exact-match)
- **Human-in-the-loop** — identify mandatory vs optional gates; persist state at checkpoints

## Common Pitfalls

- Over-engineering: using complex patterns when sequential suffices
- Adding agents that don't provide meaningful specialization
- Sharing mutable state between concurrent agents
- Ignoring latency of multi-hop communication
- Letting context windows grow unbounded

## Relevance to Orchestra Patterns

| Orchestra Concept | Maps To |
|---|---|
| Pipeline tasks (build → test → deploy) | Sequential |
| Parallel analysis/review agents | Concurrent |
| PR review with debate/consensus | Group Chat |
| Triage → specialist routing | Handoff |
| Complex incident response / adaptive planning | Magentic |

## Full Article

The complete article is indexed in the context-mode knowledge base under source `ms-agent-orchestration-patterns`. Use `ctx_search(queries: [...], source: "ms-agent-orchestration-patterns")` to query specific sections.
