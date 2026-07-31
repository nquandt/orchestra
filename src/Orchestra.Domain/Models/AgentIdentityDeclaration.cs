namespace Orchestra.Domain.Models;

/// <summary>
/// The <c>identity:</c> block of an agent definition's frontmatter
/// (spec/openspecs/access-control.md — "Agent identities — declarative"):
///
/// <code>
/// ---
/// id: security-auditor
/// name: Security Auditor
/// model: gpt-5-high
/// identity:
///   scope: tenant          # tenant | team | project
///   role: viewer
///   capabilities: [task.create, pr.comment]
///   limits:
///     periodDays: 7
///     limitUsd: 25
///     maxJobsPerDay: 40
/// ---
/// </code>
/// </summary>
public class AgentIdentityDeclaration
{
    /// <summary>The agent definition's <c>id</c> — becomes <see cref="AgentIdentity.Slug"/>.</summary>
    public string Slug { get; set; } = string.Empty;
    /// <summary>Display name; falls back to the slug.</summary>
    public string Name { get; set; } = string.Empty;
    /// <summary>tenant | team | project.</summary>
    public string Scope { get; set; } = GrantScopeTypes.Project;
    /// <summary>admin | member | viewer.</summary>
    public string Role { get; set; } = GrantRoles.Viewer;
    public List<string> Capabilities { get; set; } = [];
    /// <summary>For <c>team</c> scope: which team. Ignored for other scopes.</summary>
    public string? TeamId { get; set; }
    public int? PeriodDays { get; set; }
    public decimal? LimitUsd { get; set; }
    public int? MaxJobsPerDay { get; set; }
    public int? MaxConcurrentJobs { get; set; }
    public long? MaxTokensPerMinute { get; set; }
    /// <summary>Path of the declaring file, relative to its repo — recorded in <see cref="AgentIdentity.SourceRef"/>.</summary>
    public string SourcePath { get; set; } = string.Empty;

    public bool HasLimits =>
        PeriodDays.HasValue || LimitUsd.HasValue || MaxJobsPerDay.HasValue
        || MaxConcurrentJobs.HasValue || MaxTokensPerMinute.HasValue;
}

/// <summary>
/// Where a declaration was found. The reconciler decides admissibility from this, never from
/// anything the submitting sandbox asserts about itself.
/// </summary>
/// <param name="RepoUrl">The repo the declarations were read from.</param>
/// <param name="ProjectId">The project that repo belongs to — the only scope a target repo may declare for.</param>
/// <param name="IsCentralConfigRepo">
/// True when this repo is the tenant's central config repo, as determined server-side by
/// configuration. A repo cannot claim this about itself.
/// </param>
/// <param name="CommitSha">Commit the declarations were read at; recorded in SourceRef for provenance.</param>
public record DeclarationOrigin(
    string RepoUrl,
    string? ProjectId,
    bool IsCentralConfigRepo,
    string? CommitSha);

/// <summary>
/// Decides whether a declared scope may be honoured from the repo it was found in.
///
/// This is what prevents authority sprawl mechanically rather than by review discipline:
/// a repo must not be able to declare authority beyond itself. <c>project</c> scope is the
/// natural review locus — the people who own the code decide what may touch it. <c>team</c>
/// and <c>tenant</c> scope live in the tenant's central config repo, whose reviewers are by
/// construction the tenant admins, so branch protection there enforces the approval rule.
/// </summary>
public static class DeclarationPlacement
{
    /// <summary>Result of the placement check: honoured, or ignored with a reason to warn about.</summary>
    public record Result(bool Honoured, string? Warning);

    public static Result Check(AgentIdentityDeclaration declaration, DeclarationOrigin origin)
    {
        if (!GrantScopeTypes.IsValid(declaration.Scope))
            return new Result(false,
                $"'{declaration.Slug}' declares unknown scope '{declaration.Scope}' — expected tenant, team, or project.");

        if (!GrantRoles.IsValid(declaration.Role))
            return new Result(false,
                $"'{declaration.Slug}' declares unknown role '{declaration.Role}' — expected admin, member, or viewer.");

        if (!GrantRoles.IsAllowedForScope(declaration.Scope, declaration.Role))
            return new Result(false,
                $"'{declaration.Slug}' declares tenant scope with role '{declaration.Role}' — tenant-scope grants are " +
                "restricted to 'viewer' in v1. Enumerate team-scope grants for broader write access.");

        var isProjectScope = string.Equals(declaration.Scope, GrantScopeTypes.Project, StringComparison.OrdinalIgnoreCase);

        if (origin.IsCentralConfigRepo)
        {
            // The central config repo is the review locus for team- and tenant-scope authority.
            // Project-scope declarations there would grant reach into a repo whose own owners
            // never reviewed the decision, so they are not honoured either — placement is
            // exclusive in both directions, not merely a floor.
            return isProjectScope
                ? new Result(false,
                    $"'{declaration.Slug}' declares project scope in the central config repo — project-scope " +
                    "identities must be declared in the target repo itself.")
                : new Result(true, null);
        }

        if (!isProjectScope)
            return new Result(false,
                $"'{declaration.Slug}' declares {declaration.Scope} scope in a target repo — only the tenant's " +
                "central config repo may declare team- or tenant-scope identities. Ignored.");

        if (string.IsNullOrEmpty(origin.ProjectId))
            return new Result(false,
                $"'{declaration.Slug}' declares project scope but the source repo is not registered to a project. Ignored.");

        return new Result(true, null);
    }
}
