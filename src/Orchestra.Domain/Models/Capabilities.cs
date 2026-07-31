namespace Orchestra.Domain.Models;

/// <summary>
/// Named agent capabilities (spec/openspecs/access-control.md — "Capabilities").
///
/// Default deny: an identity lists what it holds, and anything absent is denied. There is
/// deliberately no "all" or wildcard value — a capability set is always an explicit enumeration,
/// so widening an agent's authority is always a visible diff.
///
/// Capability checks are endpoint-level (they concern verbs, not rows) and compose with the
/// row-level access scope: an agent needs both <c>pr.open</c> AND read access to the project.
/// </summary>
public static class Capabilities
{
    public const string TaskCreate = "task.create";
    public const string TaskApprove = "task.approve";
    public const string TaskReject = "task.reject";
    public const string JobStart = "job.start";
    public const string SessionStart = "session.start";
    public const string PrOpen = "pr.open";
    public const string PrComment = "pr.comment";
    public const string PrMerge = "pr.merge";
    public const string RepoWrite = "repo.write";
    public const string CredentialRead = "credential.read";

    /// <summary>Every capability the system recognises. Unknown names in a declaration are dropped with a warning.</summary>
    public static readonly IReadOnlySet<string> All = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        TaskCreate, TaskApprove, TaskReject,
        JobStart, SessionStart,
        PrOpen, PrComment, PrMerge,
        RepoWrite, CredentialRead,
    };

    public static bool IsKnown(string? capability) =>
        !string.IsNullOrWhiteSpace(capability) && All.Contains(capability.Trim());

    /// <summary>
    /// Normalises a raw capability list: trims, lowercases, drops unknown and duplicate entries.
    /// Returns the recognised set and the rejected names so the caller can warn about the latter.
    /// </summary>
    public static (IReadOnlySet<string> Known, IReadOnlyList<string> Unknown) Normalize(IEnumerable<string>? raw)
    {
        var known = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var unknown = new List<string>();
        if (raw is null) return (known, unknown);

        foreach (var entry in raw)
        {
            if (string.IsNullOrWhiteSpace(entry)) continue;
            var trimmed = entry.Trim();
            if (All.Contains(trimmed)) known.Add(trimmed.ToLowerInvariant());
            else unknown.Add(trimmed);
        }

        return (known, unknown);
    }
}

/// <summary>
/// Maps roles.md <c>Role.allowedActions</c> (a task-graph concept) onto capabilities
/// (spec/openspecs/access-control.md — "Relationship to roles.md").
///
/// Identity capabilities are the durable, enforced ceiling; <c>allowedActions</c> is per-task
/// intent. The effective set is the intersection, computed when the job token is minted.
/// </summary>
public static class RoleActions
{
    public const string CreateTask = "create_task";
    public const string ApproveTask = "approve_task";
    public const string RejectTask = "reject_task";
    public const string CreatePr = "create_pr";
    public const string CommentPr = "comment_pr";
    public const string MergePr = "merge_pr";
    public const string WriteRepo = "write_repo";
    public const string ReadOnly = "read_only";

    private static readonly Dictionary<string, string[]> ActionToCapabilities =
        new(StringComparer.OrdinalIgnoreCase)
        {
            [CreateTask] = [Capabilities.TaskCreate],
            [ApproveTask] = [Capabilities.TaskApprove],
            [RejectTask] = [Capabilities.TaskReject],
            [CreatePr] = [Capabilities.PrOpen],
            [CommentPr] = [Capabilities.PrComment],
            [MergePr] = [Capabilities.PrMerge],
            [WriteRepo] = [Capabilities.RepoWrite, Capabilities.JobStart],
            [ReadOnly] = [],
        };

    /// <summary>
    /// Translates a role's allowedActions into the capability set that role permits.
    ///
    /// A null/empty allowedActions means the role expresses no per-task restriction, so the
    /// identity's own ceiling stands unreduced. This is NOT a default-deny hole: the identity
    /// capabilities are themselves default-deny, and this only decides whether the role narrows
    /// them further. A role that means "read only" must say so explicitly with <c>read_only</c>.
    /// </summary>
    public static IReadOnlySet<string>? ToCapabilities(IEnumerable<string>? allowedActions)
    {
        if (allowedActions is null) return null;
        var actions = allowedActions.Where(a => !string.IsNullOrWhiteSpace(a)).ToList();
        if (actions.Count == 0) return null;

        var caps = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var action in actions)
        {
            if (ActionToCapabilities.TryGetValue(action.Trim(), out var mapped))
                foreach (var cap in mapped) caps.Add(cap);
        }
        return caps;
    }
}
