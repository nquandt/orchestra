using Dapper;
using Microsoft.Data.SqlClient;
using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Shared.Tests.Infrastructure;
using Xunit;

namespace Orchestra.Shared.Tests;

/// <summary>
/// The phase-6 permission rules, executed as SQL against the real baseline schema.
///
/// <para>These run against SQL Server rather than being asserted on predicate strings because the
/// failure mode is specifically a predicate that is well-formed and <i>wrong</i>: a correlated
/// subquery bound to the outer alias instead of the inner one, an <c>OR</c> whose branch escapes the
/// tenant conjunct, a join that multiplies rows. Every one of those compiles, and a string assertion
/// would pass on all of them. The conformance tests pin the shape; these pin the behaviour.</para>
/// </summary>
[Collection(SqlServerCollection.Name)]
public class PermissionRuleTests
{
    private readonly DbConnectionFactory _factory;
    private readonly JobRepository _jobs;
    private readonly ProjectRepository _projects;
    private readonly TaskRepository _tasks;
    private readonly JobEventRepository _events;
    private readonly TeamRepository _teams;
    private readonly SessionShareRepository _shares;
    private readonly ProjectGrantRepository _grants;
    private readonly string _connectionString;

    public PermissionRuleTests(SqlServerFixture sql)
    {
        _connectionString = sql.ConnectionString;
        _factory = new DbConnectionFactory(sql.ConnectionString);
        _jobs = new JobRepository(_factory);
        _projects = new ProjectRepository(_factory);
        _tasks = new TaskRepository(_factory);
        _events = new JobEventRepository(_factory);
        _teams = new TeamRepository(_factory);
        _shares = new SessionShareRepository(_factory);
        _grants = new ProjectGrantRepository(_factory);
    }

    // -----------------------------------------------------------------------------------------
    // Fixture: one tenant, one team, two users. Each test gets its own team so they do not
    // interfere — the collection is shared and the baseline seeds only one tenant.
    // -----------------------------------------------------------------------------------------

    private sealed record World(
        string TenantId,
        string TeamId,
        string AlicePrincipalId,
        string BobPrincipalId,
        string CarolPrincipalId,
        string ConnectionString)
    {
        public AccessScope Alice => AccessScope.ForPrincipal(TenantId, AlicePrincipalId, [TeamId], TeamId);

        /// <summary>Bob, who starts on no team and may be added to it by a test.</summary>
        public AccessScope BobOutsider => AccessScope.ForPrincipal(TenantId, BobPrincipalId, [], TeamId);

        /// <summary>
        /// Carol is never added to any team by any test — she is the control.
        ///
        /// <para>She exists because a scope's TeamIds are not what the SQL consults: once a test calls
        /// <see cref="MakeBobATeammateAsync"/>, a scope built for Bob with empty TeamIds still reads as
        /// a member, so Bob cannot double as the outsider in the same test. Asserting "and no one else"
        /// against him would silently assert nothing.</para>
        /// </summary>
        public AccessScope Carol => AccessScope.ForPrincipal(TenantId, CarolPrincipalId, [], TeamId);

        public AccessScope System => AccessScope.SystemForTeam(TenantId, TeamId);

        /// <summary>
        /// Puts Bob on the team for real and returns his scope.
        ///
        /// <para>Writing the <c>TeamMembers</c> row is not ceremony: the read predicates run an
        /// <c>EXISTS</c> against that table and ignore whatever <see cref="AccessScope.TeamIds"/>
        /// claims, so a scope that merely asserts membership grants nothing. That is the property that
        /// makes a revoked membership take effect on the next query, and it means a test cannot fake
        /// its way past the rule either.</para>
        /// </summary>
        public async Task<AccessScope> MakeBobATeammateAsync(string role = TeamRoles.Member)
        {
            using var conn = new SqlConnection(ConnectionString);
            await conn.ExecuteAsync(
                "INSERT INTO TeamMembers (TeamId, PrincipalId, TenantId, Role) VALUES (@Team, @P, @T, @R)",
                new { Team = TeamId, P = BobPrincipalId, T = TenantId, R = role });
            return AccessScope.ForPrincipal(TenantId, BobPrincipalId, [TeamId], TeamId);
        }
    }

    private async Task<World> NewWorldAsync()
    {
        using var conn = new SqlConnection(_connectionString);
        var tenantId = await conn.QueryFirstAsync<string>("SELECT TOP 1 Id FROM Tenants ORDER BY CreatedAt");

        var teamId = NewId();
        await conn.ExecuteAsync(
            "INSERT INTO Teams (Id, TenantId, Name, Slug) VALUES (@Id, @T, @N, @S)",
            new { Id = teamId, T = tenantId, N = "Team " + teamId, S = "team-" + teamId });

        var alice = await NewPrincipalAsync(conn, tenantId, "alice");
        var bob = await NewPrincipalAsync(conn, tenantId, "bob");
        var carol = await NewPrincipalAsync(conn, tenantId, "carol");

        await conn.ExecuteAsync(
            "INSERT INTO TeamMembers (TeamId, PrincipalId, TenantId, Role) VALUES (@Team, @P, @T, @R)",
            new { Team = teamId, P = alice, T = tenantId, R = TeamRoles.Owner });

        return new World(tenantId, teamId, alice, bob, carol, _connectionString);
    }

    private static async Task<string> NewPrincipalAsync(SqlConnection conn, string tenantId, string name)
    {
        var id = NewId();
        await conn.ExecuteAsync("""
            INSERT INTO Principals (Id, TenantId, Kind, DisplayName, Enabled)
            VALUES (@Id, @T, 'user', @N, 1)
            """, new { Id = id, T = tenantId, N = name });
        return id;
    }

    private static string NewId() => Guid.NewGuid().ToString("N")[..12];

    /// <summary>A remote session owned by <paramref name="actorId"/>, defaulting private like a human's.</summary>
    private async Task<Job> NewSessionAsync(AccessScope scope, string actorId, string? projectId = null)
    {
        var session = new Job
        {
            RepoUrl = "https://example.invalid/repo.git",
            Branch = "work",
            Prompt = "hello",
            ProjectId = projectId,
            ActorType = ActorTypes.User,
            ActorId = actorId,
            Origin = Origins.Cli,
            Status = JobStatuses.Queued,
            SessionKind = JobSessionKinds.Remote,
        };
        await _jobs.CreateAsync(scope, session);
        return session;
    }

    // -----------------------------------------------------------------------------------------
    // The acceptance-criteria walkthrough, at the data layer
    // -----------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task A_human_session_defaults_to_private_and_a_teammate_cannot_read_it()
    {
        var w = await NewWorldAsync();
        var session = await NewSessionAsync(w.Alice, w.AlicePrincipalId);

        // Keyed on the actor: a person's transcript is private even though the row is a Jobs row and
        // agent jobs in the same table default to team-visible.
        Assert.Equal(Visibilities.Private, session.Visibility);

        Assert.NotNull(await _jobs.GetByIdAsync(w.Alice, session.Id));

        // A teammate — same tenant, same team — still gets nothing. Team membership is not a bypass
        // of private; that is the whole point of the human-session default.
        var bob = await w.MakeBobATeammateAsync();
        Assert.Null(await _jobs.GetByIdAsync(bob, session.Id));
        Assert.DoesNotContain(await _jobs.ListAsync(bob, 500), j => j.Id == session.Id);
    }

    [RequiresDockerFact]
    public async Task An_agent_job_is_team_visible_without_any_share()
    {
        var w = await NewWorldAsync();
        var job = new Job
        {
            RepoUrl = "https://example.invalid/repo.git",
            Branch = "main",
            ActorType = ActorTypes.Agent,
            ActorId = "some-agent-principal",
            Origin = Origins.Agent,
            Status = JobStatuses.Queued,
        };
        await _jobs.CreateAsync(w.Alice, job);

        Assert.Equal(Visibilities.Team, job.Visibility);

        // Supervising a fleet requires seeing it — a private-by-default agent transcript would be an
        // observability regression precisely when it matters most.
        var bob = await w.MakeBobATeammateAsync();
        Assert.NotNull(await _jobs.GetByIdAsync(bob, job.Id));

        // ...but "team" still means team. Carol, on no team, sees nothing.
        Assert.Null(await _jobs.GetByIdAsync(w.Carol, job.Id));
    }

    [RequiresDockerFact]
    public async Task A_share_makes_one_session_readable_and_widens_nothing_else()
    {
        var w = await NewWorldAsync();
        var shared = await NewSessionAsync(w.Alice, w.AlicePrincipalId);
        var unshared = await NewSessionAsync(w.Alice, w.AlicePrincipalId);

        await _shares.UpsertAsync(w.Alice, shared.Id, w.BobPrincipalId, ShareRoles.Viewer, w.AlicePrincipalId);

        Assert.NotNull(await _jobs.GetByIdAsync(w.BobOutsider, shared.Id));

        // The share is per-row. Alice's other private session stays invisible — a share is not a
        // relationship with Alice, it is a grant on one transcript.
        Assert.Null(await _jobs.GetByIdAsync(w.BobOutsider, unshared.Id));
    }

    [RequiresDockerFact]
    public async Task Revoking_a_share_takes_effect_on_the_next_read()
    {
        var w = await NewWorldAsync();
        var session = await NewSessionAsync(w.Alice, w.AlicePrincipalId);

        await _shares.UpsertAsync(w.Alice, session.Id, w.BobPrincipalId, ShareRoles.Viewer, w.AlicePrincipalId);
        Assert.NotNull(await _jobs.GetByIdAsync(w.BobOutsider, session.Id));

        await _shares.DeleteAsync(w.Alice, session.Id, w.BobPrincipalId);
        Assert.Null(await _jobs.GetByIdAsync(w.BobOutsider, session.Id));
    }

    [RequiresDockerFact]
    public async Task Widening_a_session_to_team_makes_it_readable_by_the_team_and_no_one_else()
    {
        var w = await NewWorldAsync();
        var session = await NewSessionAsync(w.Alice, w.AlicePrincipalId);

        var bob = await w.MakeBobATeammateAsync();
        Assert.Null(await _jobs.GetByIdAsync(bob, session.Id));

        Assert.True(await _jobs.SetVisibilityAsync(w.Alice, session.Id, Visibilities.Team));

        Assert.NotNull(await _jobs.GetByIdAsync(bob, session.Id));
        Assert.Null(await _jobs.GetByIdAsync(w.Carol, session.Id));
    }

    // -----------------------------------------------------------------------------------------
    // Transcript-equivalence: logs and events must not be a side channel around session privacy
    // -----------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Events_of_an_unreadable_session_are_unreadable_including_through_the_global_feed()
    {
        var w = await NewWorldAsync();
        var session = await NewSessionAsync(w.Alice, w.AlicePrincipalId);

        await _events.AppendAsync(w.Alice, new JobEvent
        {
            JobId = session.Id,
            TeamId = w.TeamId,
            EventType = "agent.message",
            Data = """{"text":"a secret from the transcript"}""",
        });

        Assert.Single(await _events.GetByJobIdAsync(w.Alice, session.Id));

        // The per-job log...
        var bob = await w.MakeBobATeammateAsync();
        Assert.Empty(await _events.GetByJobIdAsync(bob, session.Id));

        // ...and the global firehose, which before phase 6 was tenant-filtered only and therefore the
        // way around every other rule.
        var feed = await _events.GetRecentAsync(bob, limit: 500);
        Assert.DoesNotContain(feed, e => e.JobId == session.Id);

        // Alice's own feed still carries it.
        Assert.Contains(await _events.GetRecentAsync(w.Alice, limit: 500), e => e.JobId == session.Id);
    }

    // -----------------------------------------------------------------------------------------
    // Projects, grants, and the agent-grant branch
    // -----------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task A_project_grant_makes_one_project_readable_to_a_non_member()
    {
        var w = await NewWorldAsync();
        var project = new Project { Name = "P" + NewId(), RepoUrl = "https://example.invalid/p.git" };
        await _projects.CreateAsync(w.Alice, project);

        Assert.NotNull(await _projects.GetByIdAsync(w.Alice, project.Id));
        Assert.Null(await _projects.GetByIdAsync(w.BobOutsider, project.Id));

        await _grants.UpsertAsync(w.Alice, project.Id, w.BobPrincipalId, GrantRoles.Viewer, w.AlicePrincipalId);

        Assert.NotNull(await _projects.GetByIdAsync(w.BobOutsider, project.Id));
        Assert.Contains(await _projects.ListAsync(w.BobOutsider), p => p.Id == project.Id);
    }

    [RequiresDockerFact]
    public async Task A_tenant_scope_agent_grant_covers_projects_created_after_it_was_issued()
    {
        var w = await NewWorldAsync();

        using var conn = new SqlConnection(_connectionString);
        var agentPrincipalId = await NewPrincipalAsync(conn, w.TenantId, "audit-agent");
        await conn.ExecuteAsync("""
            INSERT INTO AgentGrants (Id, TenantId, AgentPrincipalId, ScopeType, ScopeId, Role)
            VALUES (@Id, @T, @A, 'tenant', NULL, 'viewer')
            """, new { Id = NewId(), T = w.TenantId, A = agentPrincipalId });

        // Created AFTER the grant — this is the property that keeps a cross-cutting agent maintainable
        // at factory scale, and it only holds because the predicate matches on scope type rather than
        // on an enumerated id list.
        var project = new Project { Name = "P" + NewId(), RepoUrl = "https://example.invalid/late.git" };
        await _projects.CreateAsync(w.Alice, project);

        var agentScope = AccessScope.ForPrincipal(w.TenantId, agentPrincipalId);
        Assert.NotNull(await _projects.GetByIdAsync(agentScope, project.Id));
    }

    [RequiresDockerFact]
    public async Task A_task_is_readable_through_its_project_but_not_across_teams()
    {
        var w = await NewWorldAsync();
        var project = new Project { Name = "P" + NewId(), RepoUrl = "https://example.invalid/t.git" };
        await _projects.CreateAsync(w.Alice, project);

        var task = new AgentTask
        {
            Title = "T" + NewId(),
            ProjectId = project.Id,
            Status = TaskStatuses.Ready,
            ActorType = ActorTypes.User,
            ActorId = w.AlicePrincipalId,
            Origin = Origins.Api,
        };
        await _tasks.CreateAsync(w.Alice, task);

        var bob = await w.MakeBobATeammateAsync();
        Assert.NotNull(await _tasks.GetByIdAsync(w.Alice, task.Id));
        Assert.Null(await _tasks.GetByIdAsync(w.Carol, task.Id));

        // A project grant carries the project's tasks with it — otherwise a grant would convey a
        // project you can see and no work inside it.
        await _grants.UpsertAsync(w.Alice, project.Id, w.CarolPrincipalId, GrantRoles.Viewer, w.AlicePrincipalId);
        Assert.NotNull(await _tasks.GetByIdAsync(w.Carol, task.Id));
    }

    // -----------------------------------------------------------------------------------------
    // The System scope must not have changed behaviour at all
    // -----------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task A_System_scope_still_reads_every_row_in_its_tenant()
    {
        var w = await NewWorldAsync();
        var session = await NewSessionAsync(w.Alice, w.AlicePrincipalId);

        // The Processor and scheduler act on rows they did not create and hold no share in. If phase 6
        // had leaked a visibility term into the System branch, this would return null and jobs would
        // silently stop progressing.
        Assert.NotNull(await _jobs.GetByIdAsync(w.System, session.Id));
        Assert.Equal(Visibilities.Private, session.Visibility);
    }

    [RequiresDockerFact]
    public async Task A_System_scope_never_crosses_the_tenant_boundary()
    {
        var w = await NewWorldAsync();
        var session = await NewSessionAsync(w.Alice, w.AlicePrincipalId);

        // System widens principal checks and only those. The tenant predicate is not negotiable, in
        // either mode — that is invariant I-2 and the whole isolation claim rests on it.
        var otherTenant = AccessScope.System("no-such-tnt");
        Assert.Null(await _jobs.GetByIdAsync(otherTenant, session.Id));
    }

    // -----------------------------------------------------------------------------------------
    // Team membership
    // -----------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Teams_are_visible_only_to_their_members()
    {
        var w = await NewWorldAsync();

        Assert.NotNull(await _teams.GetByIdAsync(w.Alice, w.TeamId));
        Assert.Null(await _teams.GetByIdAsync(w.BobOutsider, w.TeamId));

        await _teams.AddMemberAsync(w.Alice, w.TeamId, w.BobPrincipalId, TeamRoles.Member);

        // The read predicates run EXISTS against TeamMembers rather than reading the scope's TeamIds,
        // so a membership added mid-flight is visible to the very next query — no stale snapshot.
        Assert.NotNull(await _teams.GetByIdAsync(w.BobOutsider, w.TeamId));
    }

    [RequiresDockerFact]
    public async Task Adding_an_existing_member_changes_their_role_rather_than_failing_on_the_primary_key()
    {
        var w = await NewWorldAsync();
        await _teams.AddMemberAsync(w.Alice, w.TeamId, w.BobPrincipalId, TeamRoles.Member);
        await _teams.AddMemberAsync(w.Alice, w.TeamId, w.BobPrincipalId, TeamRoles.Admin);

        var member = await _teams.GetMemberAsync(w.Alice, w.TeamId, w.BobPrincipalId);
        Assert.Equal(TeamRoles.Admin, member!.Role);
        Assert.Single(await _teams.ListMembersAsync(w.Alice, w.TeamId), m => m.PrincipalId == w.BobPrincipalId);
    }
}
