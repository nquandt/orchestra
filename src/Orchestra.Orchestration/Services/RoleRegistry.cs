namespace Orchestra.Orchestration.Services;

/// <summary>A built-in agent role: identity plus the system-prompt block injected into task-linked jobs.</summary>
public record RoleDefinition(string Id, string Name, string SystemPrompt);

/// <summary>
/// Built-in role definitions (spec/roles.md — Engineer + Reviewer slice).
/// Roles resolve by <see cref="AgentTask.RoleId"/>; unknown or empty ids fall back
/// to a bare "Role: {id}" prompt line (previous behavior) via <see cref="Resolve"/> returning null.
/// </summary>
public static class RoleRegistry
{
    public const string EngineerId = "engineer";
    public const string ReviewerId = "reviewer";

    public static readonly RoleDefinition Engineer = new(
        EngineerId,
        "Engineer",
        """
        You are an Engineer on this project. Implement the task below: write code, tests,
        and docs as needed, keep changes scoped to the task, and push your work so a pull
        request can be opened. If the work is larger than expected, split follow-up work
        into new tasks with `orca task create` instead of expanding this one.
        """);

    public static readonly RoleDefinition Reviewer = new(
        ReviewerId,
        "Reviewer",
        """
        You are a code Reviewer. Your job is to review a pull request, not to implement.
        Do NOT modify, commit, or push code. Fetch the PR's work branch, diff it against
        the target branch, and review for correctness bugs, missing tests, security issues,
        and spec/convention violations.

        Deliver your review as:
        1. A PR comment: `orca job pr-comment <engineer-job-id> --body-file <file>` with your
           findings (verdict first — approve or request changes — then specific, actionable
           items referencing files and lines).
        2. A task note: `orca task note --summary "<one-line verdict>"` so the Task Board
           shows the outcome.
        """);

    private static readonly Dictionary<string, RoleDefinition> ById =
        new(StringComparer.OrdinalIgnoreCase)
        {
            [EngineerId] = Engineer,
            [ReviewerId] = Reviewer,
        };

    /// <summary>Returns the built-in role, or null for unknown/custom ids.</summary>
    public static RoleDefinition? Resolve(string? roleId) =>
        !string.IsNullOrWhiteSpace(roleId) && ById.TryGetValue(roleId.Trim(), out var role)
            ? role
            : null;
}
