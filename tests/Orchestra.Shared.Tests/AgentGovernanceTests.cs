using Orchestra.Domain.Models;
using Xunit;

namespace Orchestra.Shared.Tests;

/// <summary>
/// Phase 4 governance: capabilities, job binding, and agent provenance.
///
/// The provenance tests exist because that mapping was silently lost once already and nothing
/// caught it — an agent-created task simply rendered as user-created with no source job.
/// </summary>
public class AgentGovernanceTests
{
    private static AgentJobIdentity Agent(string jobId, params string[] caps) =>
        new("tenant01", jobId, "agentprincipal", caps.ToHashSet(StringComparer.OrdinalIgnoreCase));

    // --- Capabilities: default deny ---

    [Fact]
    public void Agent_holding_the_capability_is_allowed()
    {
        var agent = Agent("job_a", Capabilities.PrOpen);
        Assert.Equal(AccessDecision.Allowed, AgentAuthorization.RequireCapability(agent, Capabilities.PrOpen));
    }

    [Fact]
    public void Identity_without_pr_merge_is_refused_merge_while_holding_pr_open()
    {
        // The spec's headline acceptance criterion for phase 4.
        var agent = Agent("job_a", Capabilities.PrOpen);

        Assert.Equal(AccessDecision.Allowed, AgentAuthorization.RequireCapability(agent, Capabilities.PrOpen));
        Assert.Equal(AccessDecision.MissingCapability, AgentAuthorization.RequireCapability(agent, Capabilities.PrMerge));
    }

    [Fact]
    public void An_agent_with_no_capabilities_is_denied_everything()
    {
        var agent = Agent("job_a");
        foreach (var capability in Capabilities.All)
            Assert.Equal(AccessDecision.MissingCapability, AgentAuthorization.RequireCapability(agent, capability));
    }

    [Fact]
    public void A_human_caller_is_not_capability_checked()
    {
        // Capabilities constrain agents; humans are constrained by team and project role (phase 6).
        Assert.Equal(AccessDecision.Allowed, AgentAuthorization.RequireCapability(null, Capabilities.PrMerge));
    }

    // --- Job binding ---

    [Fact]
    public void A_token_minted_for_one_job_is_rejected_against_another()
    {
        var agent = Agent("job_a", Capabilities.PrOpen);

        Assert.Equal(AccessDecision.Allowed, AgentAuthorization.RequireJobBinding(agent, "job_a"));
        Assert.Equal(AccessDecision.WrongJob, AgentAuthorization.RequireJobBinding(agent, "job_b"));
    }

    [Fact]
    public void Job_binding_is_case_sensitive_and_exact()
    {
        var agent = Agent("job_a", Capabilities.PrOpen);
        Assert.Equal(AccessDecision.WrongJob, AgentAuthorization.RequireJobBinding(agent, "JOB_A"));
        Assert.Equal(AccessDecision.WrongJob, AgentAuthorization.RequireJobBinding(agent, "job_a "));
    }

    // --- Provenance (debt D-3) ---

    [Fact]
    public void An_agent_created_task_records_the_signed_job_as_its_source()
    {
        var agent = Agent("job_source", Capabilities.TaskCreate);

        var provenance = TaskProvenance.Resolve(agent, userPrincipalId: "someuser");

        Assert.Equal(ActorTypes.Agent, provenance.ActorType);
        Assert.Equal("agentprincipal", provenance.ActorId);
        Assert.Equal("job_source", provenance.TriggeredByJobId);
        Assert.Equal(Origins.Agent, provenance.Origin);
    }

    [Fact]
    public void An_agent_created_task_is_attributed_to_the_agent_not_the_signed_in_user()
    {
        // Before phase 4 the user principal was written as ActorId even for agent-created tasks.
        var provenance = TaskProvenance.Resolve(Agent("job_source"), userPrincipalId: "humanprincipal");
        Assert.NotEqual("humanprincipal", provenance.ActorId);
    }

    [Fact]
    public void A_human_created_task_has_no_triggering_job()
    {
        var provenance = TaskProvenance.Resolve(agent: null, userPrincipalId: "humanprincipal");

        Assert.Equal(ActorTypes.User, provenance.ActorType);
        Assert.Equal("humanprincipal", provenance.ActorId);
        Assert.Null(provenance.TriggeredByJobId);
        Assert.Equal(Origins.Dashboard, provenance.Origin);
    }

    [Theory]
    [InlineData("cli", Origins.Cli)]
    [InlineData("api", Origins.Api)]
    [InlineData("dashboard", Origins.Dashboard)]
    [InlineData("CLI", Origins.Cli)]
    [InlineData("nonsense", Origins.Dashboard)]
    [InlineData(null, Origins.Dashboard)]
    public void Origin_stays_a_closed_set(string? requested, string expected)
    {
        var provenance = TaskProvenance.Resolve(agent: null, userPrincipalId: "u", requestedOrigin: requested);
        Assert.Equal(expected, provenance.Origin);
    }

    [Fact]
    public void A_body_supplied_origin_cannot_forge_agent_provenance()
    {
        // The old "agent:{jobId}" string in the body is gone. Nothing a caller sends can produce
        // agent provenance any more — only a signed token can.
        var provenance = TaskProvenance.Resolve(agent: null, userPrincipalId: "u", requestedOrigin: "agent");

        Assert.Equal(ActorTypes.User, provenance.ActorType);
        Assert.Null(provenance.TriggeredByJobId);
        Assert.Equal(Origins.Dashboard, provenance.Origin);
    }

    // --- Capability normalization ---

    [Fact]
    public void Unknown_capabilities_are_dropped_not_honoured()
    {
        var (known, unknown) = Capabilities.Normalize(["pr.open", "pr.merge ", "not.a.capability", "PR.OPEN"]);

        Assert.Contains(Capabilities.PrOpen, known);
        Assert.Contains(Capabilities.PrMerge, known);
        Assert.Equal(2, known.Count); // PR.OPEN deduplicates against pr.open
        Assert.Equal(["not.a.capability"], unknown);
    }

    [Fact]
    public void A_corrupt_capability_blob_fails_closed()
    {
        var identity = new AgentIdentity { CapabilitiesJson = "{not json" };
        Assert.Empty(identity.GetCapabilities());
    }

    [Fact]
    public void An_identity_with_no_capabilities_column_holds_nothing()
    {
        Assert.Empty(new AgentIdentity { CapabilitiesJson = null }.GetCapabilities());
    }

    // --- Role intersection (roles.md reconciliation) ---

    [Fact]
    public void Effective_capabilities_are_the_intersection_of_identity_and_role()
    {
        var identityCaps = new HashSet<string>(
            [Capabilities.PrOpen, Capabilities.PrMerge, Capabilities.RepoWrite], StringComparer.OrdinalIgnoreCase);

        // A Reviewer role's allowedActions do not include merging or writing.
        var roleCaps = RoleActions.ToCapabilities([RoleActions.ReadOnly, RoleActions.CommentPr]);
        Assert.NotNull(roleCaps);

        var effective = identityCaps.Where(roleCaps!.Contains).ToHashSet(StringComparer.OrdinalIgnoreCase);

        Assert.DoesNotContain(Capabilities.PrMerge, effective);
        Assert.DoesNotContain(Capabilities.RepoWrite, effective);
    }

    [Fact]
    public void A_role_with_no_allowed_actions_does_not_narrow_the_identity_ceiling()
    {
        // Null means "this role expresses no restriction", not "deny everything" — the identity's
        // capability set is itself already default-deny.
        Assert.Null(RoleActions.ToCapabilities(null));
        Assert.Null(RoleActions.ToCapabilities([]));
    }
}
