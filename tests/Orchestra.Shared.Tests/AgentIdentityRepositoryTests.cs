using Dapper;
using Microsoft.Data.SqlClient;
using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Shared.Tests.Infrastructure;
using Xunit;

namespace Orchestra.Shared.Tests;

/// <summary>
/// Exercises the phase-4 SQL against the real baseline schema.
///
/// These run against SQL Server rather than being mocked because the failure mode they guard is
/// specifically a query that compiles and then throws at runtime — a mistyped column, a Dapper
/// mapping that does not bind, an IN clause with an empty list.
/// </summary>
[Collection(SqlServerCollection.Name)]
public class AgentIdentityRepositoryTests
{
    private readonly AgentIdentityRepository _repo;
    private readonly JobRepository _jobs;
    private readonly string _connectionString;

    public AgentIdentityRepositoryTests(SqlServerFixture sql)
    {
        _connectionString = sql.ConnectionString;
        var factory = new DbConnectionFactory(sql.ConnectionString);
        _repo = new AgentIdentityRepository(factory);
        _jobs = new JobRepository(factory);
    }

    /// <summary>The baseline seeds one tenant; everything here hangs off it.</summary>
    private async Task<string> SeedTenantIdAsync()
    {
        using var conn = new SqlConnection(_connectionString);
        return await conn.QueryFirstAsync<string>("SELECT TOP 1 Id FROM Tenants ORDER BY CreatedAt");
    }

    /// <summary>
    /// A system scope over the seeded tenant and its default team. Phase 5 made this the only way to
    /// reach the data layer at all, so every test builds one before touching a repository.
    /// </summary>
    private async Task<AccessScope> SeedScopeAsync()
    {
        using var conn = new SqlConnection(_connectionString);
        var row = await conn.QueryFirstAsync<(string Id, string? DefaultTeamId)>(
            "SELECT TOP 1 Id, DefaultTeamId FROM Tenants ORDER BY CreatedAt");
        return AccessScope.SystemForTeam(row.Id, row.DefaultTeamId!);
    }

    private static (Principal, AgentIdentity) NewIdentity(string tenantId, string slug, params string[] caps)
    {
        var principal = new Principal
        {
            TenantId = tenantId,
            Kind = PrincipalKinds.Agent,
            DisplayName = slug,
            Enabled = true,
        };
        var identity = new AgentIdentity
        {
            PrincipalId = principal.Id,
            TenantId = tenantId,
            Slug = slug,
            Source = AgentIdentitySources.Declared,
            SourceRef = AgentSourceRef.Format("https://github.com/acme/service", "abc123", $".orchestra/agents/{slug}.md"),
            Enabled = true,
        };
        identity.SetCapabilities(caps);
        return (principal, identity);
    }

    [RequiresDockerFact]
    public async Task Creates_and_reads_back_an_identity_with_its_capabilities()
    {
        var tenantId = await SeedTenantIdAsync();
        var scope = await SeedScopeAsync();
        var slug = $"auditor-{Guid.NewGuid():N}"[..20];
        var (principal, identity) = NewIdentity(tenantId, slug, Capabilities.PrOpen, Capabilities.TaskCreate);

        await _repo.CreateAsync(scope, principal, identity);

        var loaded = await _repo.GetBySlugAsync(scope, slug);
        Assert.NotNull(loaded);
        Assert.Equal(principal.Id, loaded!.PrincipalId);
        Assert.True(loaded.Enabled);
        Assert.Equal(
            new[] { Capabilities.PrOpen, Capabilities.TaskCreate }.OrderBy(c => c),
            loaded.GetCapabilities().OrderBy(c => c));

        var byPrincipal = await _repo.GetByPrincipalIdAsync(scope, principal.Id);
        Assert.Equal(slug, byPrincipal!.Slug);
    }

    [RequiresDockerFact]
    public async Task An_identity_is_not_visible_from_another_tenant()
    {
        var tenantId = await SeedTenantIdAsync();
        var scope = await SeedScopeAsync();
        var slug = $"scoped-{Guid.NewGuid():N}"[..20];
        var (principal, identity) = NewIdentity(tenantId, slug);
        await _repo.CreateAsync(scope, principal, identity);

        // Every query leads with TenantId; a different tenant must see nothing.
        Assert.Null(await _repo.GetBySlugAsync(AccessScope.System("othertenant1"), slug));
        Assert.Null(await _repo.GetByPrincipalIdAsync(AccessScope.System("othertenant1"), principal.Id));
    }

    [RequiresDockerFact]
    public async Task Disabling_an_identity_also_disables_its_principal()
    {
        // Principals.Enabled is the kill switch checked at scope construction. Leaving it set would
        // let a "disabled" agent keep authenticating.
        var tenantId = await SeedTenantIdAsync();
        var scope = await SeedScopeAsync();
        var slug = $"disabled-{Guid.NewGuid():N}"[..20];
        var (principal, identity) = NewIdentity(tenantId, slug, Capabilities.PrOpen);
        await _repo.CreateAsync(scope, principal, identity);

        await _repo.SetEnabledAsync(scope, principal.Id, false);

        Assert.False((await _repo.GetBySlugAsync(scope, slug))!.Enabled);

        using var conn = new SqlConnection(_connectionString);
        var principalEnabled = await conn.QueryFirstAsync<bool>(
            "SELECT Enabled FROM Principals WHERE TenantId = @TenantId AND Id = @Id",
            new { TenantId = tenantId, Id = principal.Id });
        Assert.False(principalEnabled);
    }

    [RequiresDockerFact]
    public async Task Declared_identities_are_found_by_the_repo_that_declared_them()
    {
        var tenantId = await SeedTenantIdAsync();
        var scope = await SeedScopeAsync();
        var slug = $"declared-{Guid.NewGuid():N}"[..20];
        var (principal, identity) = NewIdentity(tenantId, slug);
        await _repo.CreateAsync(scope, principal, identity);

        var fromDeclaringRepo = await _repo.ListDeclaredByRepoAsync(scope, "https://github.com/acme/service");
        Assert.Contains(fromDeclaringRepo, i => i.Slug == slug);

        // A different repo must not be able to see — and therefore disable — this identity.
        var fromOtherRepo = await _repo.ListDeclaredByRepoAsync(scope, "https://github.com/acme/other");
        Assert.DoesNotContain(fromOtherRepo, i => i.Slug == slug);
    }

    [RequiresDockerFact]
    public async Task Grants_replace_cleanly_and_refuse_a_tenant_scope_write_role()
    {
        var tenantId = await SeedTenantIdAsync();
        var scope = await SeedScopeAsync();
        var slug = $"granted-{Guid.NewGuid():N}"[..20];
        var (principal, identity) = NewIdentity(tenantId, slug);
        await _repo.CreateAsync(scope, principal, identity);

        await _repo.ReplaceGrantsAsync(scope, principal.Id, [
            new AgentGrant
            {
                TenantId = tenantId,
                AgentPrincipalId = principal.Id,
                ScopeType = GrantScopeTypes.Project,
                ScopeId = "proj01",
                Role = GrantRoles.Member,
            }]);

        var grants = (await _repo.ListGrantsAsync(scope, principal.Id)).ToList();
        Assert.Single(grants);
        Assert.Equal(GrantScopeTypes.Project, grants[0].ScopeType);

        // Replacing narrows rather than accumulating — otherwise a narrowed declaration would leave
        // the old, wider grant in force.
        await _repo.ReplaceGrantsAsync(scope, principal.Id, [
            new AgentGrant
            {
                TenantId = tenantId,
                AgentPrincipalId = principal.Id,
                ScopeType = GrantScopeTypes.Tenant,
                ScopeId = null,
                Role = GrantRoles.Viewer,
            }]);

        grants = (await _repo.ListGrantsAsync(scope, principal.Id)).ToList();
        Assert.Single(grants);
        Assert.Equal(GrantScopeTypes.Tenant, grants[0].ScopeType);

        // The v1 blast-radius rule is enforced in code, not by a CHECK constraint.
        await Assert.ThrowsAsync<ArgumentException>(() =>
            _repo.AddGrantAsync(scope, new AgentGrant
            {
                TenantId = tenantId,
                AgentPrincipalId = principal.Id,
                ScopeType = GrantScopeTypes.Tenant,
                ScopeId = null,
                Role = GrantRoles.Admin,
            }));
    }

    [RequiresDockerFact]
    public async Task Spend_limits_upsert_and_resolve_for_a_principal_with_no_teams()
    {
        // The empty-team-list path is the one that would throw on a malformed IN clause.
        var tenantId = await SeedTenantIdAsync();
        var scope = await SeedScopeAsync();
        var slug = $"limited-{Guid.NewGuid():N}"[..20];
        var (principal, identity) = NewIdentity(tenantId, slug);
        await _repo.CreateAsync(scope, principal, identity);

        await _repo.UpsertLimitAsync(scope, new SpendLimit
        {
            TenantId = tenantId,
            SubjectType = SpendSubjectTypes.Principal,
            SubjectId = principal.Id,
            PeriodDays = 7,
            LimitUsd = 25m,
            MaxJobsPerDay = 40,
        });

        var limits = (await _repo.ListApplicableAsync(scope, principal.Id)).ToList();
        var mine = limits.Single(l => l.SubjectId == principal.Id);
        Assert.Equal(7, mine.PeriodDays);
        Assert.Equal(25m, mine.LimitUsd);
        Assert.Equal(40, mine.MaxJobsPerDay);

        // Upsert updates in place rather than inserting a duplicate (the unique constraint would
        // otherwise throw on the second reconcile).
        await _repo.UpsertLimitAsync(scope, new SpendLimit
        {
            TenantId = tenantId,
            SubjectType = SpendSubjectTypes.Principal,
            SubjectId = principal.Id,
            PeriodDays = 30,
            LimitUsd = 100m,
        });

        limits = (await _repo.ListApplicableAsync(scope, principal.Id)).ToList();
        mine = limits.Single(l => l.SubjectId == principal.Id);
        Assert.Equal(30, mine.PeriodDays);
        Assert.Equal(100m, mine.LimitUsd);
    }

    [RequiresDockerFact]
    public async Task Spend_limits_resolve_with_an_explicit_team_list()
    {
        var tenantId = await SeedTenantIdAsync();
        var scope = await SeedScopeAsync();
        var limits = await _repo.ListApplicableAsync(scope, "someprincipal", ["team01", "team02"]);
        Assert.NotNull(limits); // The query must execute; an empty result is fine.
    }

    [RequiresDockerFact]
    public async Task Spend_aggregation_queries_execute_against_the_real_schema()
    {
        // These feed the 429 decision. A broken query here would refuse or admit every job.
        var tenantId = await SeedTenantIdAsync();
        var scope = await SeedScopeAsync();
        var actorId = Guid.NewGuid().ToString("N")[..12];
        var since = DateTime.UtcNow.AddDays(-30);

        Assert.Equal(0m, await _jobs.SumCostByActorAsync(scope, actorId, since));
        Assert.Equal(0, await _jobs.CountByActorSinceAsync(scope, actorId, since));
        Assert.Equal(0, await _jobs.CountActiveByActorAsync(scope, actorId));

        Assert.True(await _jobs.SumCostByTenantAsync(scope, since) >= 0m);
        Assert.True(await _jobs.CountByTenantSinceAsync(scope, since) >= 0);
        Assert.True(await _jobs.CountActiveByTenantAsync(scope) >= 0);
    }

    [RequiresDockerFact]
    public async Task A_job_row_carries_its_tenant_so_a_token_can_pin_it()
    {
        // Job token minting reads Job.TenantId. If the column did not map, every mint would fail
        // with "no tenant on the job row" and no sandbox would get a credential.
        var scope = await SeedScopeAsync();
        var job = new Job
        {
            TaskId = null,
            RepoUrl = "https://github.com/acme/service",
            Prompt = "test",
            Status = JobStatuses.Queued,
            ActorType = ActorTypes.User,
            ActorId = "someprincipal",
            Origin = Origins.Api,
        };
        await _jobs.CreateAsync(scope, job);

        var loaded = await _jobs.GetByIdAsync(scope, job.Id);
        Assert.NotNull(loaded);
        Assert.False(string.IsNullOrEmpty(loaded!.TenantId));
    }
}
