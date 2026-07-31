using Orchestra.Domain.Models;
using Xunit;

namespace Orchestra.Shared.Tests;

/// <summary>
/// "Where a declaration may live is determined by its scope" — the rule that prevents authority
/// sprawl mechanically rather than by review discipline. A repo must not be able to declare
/// authority beyond itself.
/// </summary>
public class AgentDeclarationPlacementTests
{
    private static AgentIdentityDeclaration Declaration(string scope, string role = GrantRoles.Viewer) =>
        new() { Slug = "auditor", Scope = scope, Role = role, SourcePath = ".orchestra/agents/auditor.md" };

    private static DeclarationOrigin TargetRepo(string? projectId = "proj01") =>
        new("https://github.com/acme/service", projectId, IsCentralConfigRepo: false, CommitSha: "abc123");

    private static DeclarationOrigin CentralConfigRepo() =>
        new("https://github.com/acme/orchestra-config", null, IsCentralConfigRepo: true, CommitSha: "abc123");

    [Fact]
    public void Project_scope_is_honoured_from_the_target_repo()
    {
        var result = DeclarationPlacement.Check(Declaration(GrantScopeTypes.Project), TargetRepo());
        Assert.True(result.Honoured);
        Assert.Null(result.Warning);
    }

    [Fact]
    public void Tenant_scope_declared_in_a_target_repo_is_ignored_with_a_warning()
    {
        // The case the spec calls out explicitly: a repo declaring authority over the whole tenant.
        var result = DeclarationPlacement.Check(Declaration(GrantScopeTypes.Tenant), TargetRepo());

        Assert.False(result.Honoured);
        Assert.Contains("central config repo", result.Warning);
    }

    [Fact]
    public void Team_scope_declared_in_a_target_repo_is_ignored_with_a_warning()
    {
        var result = DeclarationPlacement.Check(Declaration(GrantScopeTypes.Team), TargetRepo());

        Assert.False(result.Honoured);
        Assert.Contains("central config repo", result.Warning);
    }

    [Fact]
    public void Tenant_and_team_scope_are_honoured_from_the_central_config_repo()
    {
        Assert.True(DeclarationPlacement.Check(Declaration(GrantScopeTypes.Tenant), CentralConfigRepo()).Honoured);
        Assert.True(DeclarationPlacement.Check(Declaration(GrantScopeTypes.Team, GrantRoles.Member), CentralConfigRepo()).Honoured);
    }

    [Fact]
    public void Project_scope_declared_in_the_central_config_repo_is_ignored()
    {
        // Placement is exclusive in both directions: the central repo granting reach into a target
        // repo would bypass the review of the people who own that code.
        var result = DeclarationPlacement.Check(Declaration(GrantScopeTypes.Project), CentralConfigRepo());

        Assert.False(result.Honoured);
        Assert.Contains("target repo itself", result.Warning);
    }

    [Fact]
    public void Tenant_scope_is_restricted_to_viewer()
    {
        // A write-capable agent with automatic reach into every project — including projects that
        // do not exist yet — is the largest blast radius one row can create.
        foreach (var role in new[] { GrantRoles.Admin, GrantRoles.Member })
        {
            var result = DeclarationPlacement.Check(Declaration(GrantScopeTypes.Tenant, role), CentralConfigRepo());
            Assert.False(result.Honoured);
            Assert.Contains("restricted to 'viewer'", result.Warning);
        }

        Assert.True(DeclarationPlacement.Check(Declaration(GrantScopeTypes.Tenant, GrantRoles.Viewer), CentralConfigRepo()).Honoured);
    }

    [Fact]
    public void Project_scope_without_a_registered_project_is_ignored()
    {
        var result = DeclarationPlacement.Check(Declaration(GrantScopeTypes.Project), TargetRepo(projectId: null));

        Assert.False(result.Honoured);
        Assert.Contains("not registered to a project", result.Warning);
    }

    [Theory]
    [InlineData("galaxy")]
    [InlineData("")]
    public void An_unknown_scope_is_ignored(string scope)
    {
        var result = DeclarationPlacement.Check(Declaration(scope), TargetRepo());
        Assert.False(result.Honoured);
        Assert.Contains("unknown scope", result.Warning);
    }

    [Fact]
    public void An_unknown_role_is_ignored()
    {
        var result = DeclarationPlacement.Check(Declaration(GrantScopeTypes.Project, "superuser"), TargetRepo());
        Assert.False(result.Honoured);
        Assert.Contains("unknown role", result.Warning);
    }

    // --- SourceRef round-tripping: this is what ties an identity to the repo that may disable it ---

    [Fact]
    public void SourceRef_round_trips()
    {
        var formatted = AgentSourceRef.Format("https://github.com/acme/service", "abc123", ".orchestra/agents/a.md");
        var parsed = AgentSourceRef.Parse(formatted);

        Assert.NotNull(parsed);
        Assert.Equal("https://github.com/acme/service", parsed!.Value.RepoUrl);
        Assert.Equal("abc123", parsed.Value.CommitSha);
        Assert.Equal(".orchestra/agents/a.md", parsed.Value.FilePath);
    }

    [Fact]
    public void SourceRef_matches_the_same_repo_written_differently()
    {
        // Treating these as different repos would let one spelling disable identities declared
        // under another.
        var formatted = AgentSourceRef.Format("https://github.com/acme/service.git", null, ".orchestra/agents/a.md");

        Assert.True(AgentSourceRef.MatchesRepo(formatted, "https://github.com/acme/service"));
        Assert.True(AgentSourceRef.MatchesRepo(formatted, "https://github.com/acme/service/"));
        Assert.True(AgentSourceRef.MatchesRepo(formatted, "https://github.com/acme/service.git"));
    }

    [Fact]
    public void SourceRef_does_not_match_a_different_repo()
    {
        var formatted = AgentSourceRef.Format("https://github.com/acme/service", "abc", "a.md");

        Assert.False(AgentSourceRef.MatchesRepo(formatted, "https://github.com/acme/other"));
        // A prefix must not match — "service" vs "service-internal".
        Assert.False(AgentSourceRef.MatchesRepo(formatted, "https://github.com/acme/service-internal"));
    }

    [Fact]
    public void A_repo_url_containing_a_like_wildcard_still_matches_exactly()
    {
        // Underscores are LIKE wildcards; this is why repo matching is done in memory rather than
        // with a SQL prefix match.
        var formatted = AgentSourceRef.Format("https://github.com/acme/my_service", null, "a.md");

        Assert.True(AgentSourceRef.MatchesRepo(formatted, "https://github.com/acme/my_service"));
        Assert.False(AgentSourceRef.MatchesRepo(formatted, "https://github.com/acme/myXservice"));
    }

    [Fact]
    public void A_malformed_source_ref_matches_nothing()
    {
        Assert.False(AgentSourceRef.MatchesRepo(null, "https://github.com/acme/service"));
        Assert.False(AgentSourceRef.MatchesRepo("", "https://github.com/acme/service"));
        Assert.False(AgentSourceRef.MatchesRepo("just-a-path.md", "https://github.com/acme/service"));
    }

    [Theory]
    [InlineData("https://github.com/Acme/Service", "https://github.com/acme/service")]
    [InlineData("https://GitHub.com/acme/service", "https://github.com/acme/service")]
    [InlineData("https://github.com/acme/service.git", "https://github.com/acme/service/")]
    public void Repo_equality_is_case_insensitive_and_agrees_with_source_ref_matching(string left, string right)
    {
        // These two comparisons must never disagree. When SameRepo was inlined as `==` at the
        // admission call sites it was case-sensitive while MatchesRepo was not, so a repo could be
        // judged the same for identity ownership and different for reconciliation admission —
        // failing closed, but with a refusal nobody could explain.
        Assert.True(AgentSourceRef.SameRepo(left, right));

        var sourceRef = AgentSourceRef.Format(left, "abc123", ".orchestra/agents/a.md");
        Assert.True(AgentSourceRef.MatchesRepo(sourceRef, right));
    }

    [Fact]
    public void Repo_equality_still_separates_genuinely_different_repos()
    {
        Assert.False(AgentSourceRef.SameRepo("https://github.com/acme/service", "https://github.com/acme/other"));
        Assert.False(AgentSourceRef.SameRepo("https://github.com/acme/service", "https://github.com/acme/service-internal"));
        // Different hosts are different repos even when the path matches.
        Assert.False(AgentSourceRef.SameRepo("https://github.com/acme/service", "https://gitlab.com/acme/service"));
    }

    [Fact]
    public void Repo_equality_handles_null_and_empty_without_matching_everything()
    {
        // A null central-config setting must not make every repo the central config repo.
        Assert.False(AgentSourceRef.SameRepo(null, "https://github.com/acme/service"));
        Assert.False(AgentSourceRef.SameRepo("https://github.com/acme/service", null));
    }

    [Fact]
    public void Tenant_scope_grant_restriction_is_enforced_at_the_grant_level_too()
    {
        // Belt and braces: the placement check is the declarative path, this is the repository path.
        Assert.False(GrantRoles.IsAllowedForScope(GrantScopeTypes.Tenant, GrantRoles.Admin));
        Assert.False(GrantRoles.IsAllowedForScope(GrantScopeTypes.Tenant, GrantRoles.Member));
        Assert.True(GrantRoles.IsAllowedForScope(GrantScopeTypes.Tenant, GrantRoles.Viewer));
        Assert.True(GrantRoles.IsAllowedForScope(GrantScopeTypes.Team, GrantRoles.Admin));
        Assert.True(GrantRoles.IsAllowedForScope(GrantScopeTypes.Project, GrantRoles.Member));
    }
}
