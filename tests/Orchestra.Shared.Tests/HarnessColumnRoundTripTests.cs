using Dapper;
using Microsoft.Data.SqlClient;
using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Shared.Tests.Infrastructure;
using Xunit;

namespace Orchestra.Shared.Tests;

/// <summary>
/// Migration 003's two columns, against a real database with the real DbUp migrations.
///
/// <para>The second test is the one that matters. A job inserted <b>without</b> harness or mode must
/// read back NULL and behave as it always did — that is what proves migration 003 broke nothing for
/// the rows and callers that existed before it. The first test only proves the new feature works,
/// which is the easier half.</para>
/// </summary>
[Collection(SqlServerCollection.Name)]
public class HarnessColumnRoundTripTests
{
    private readonly JobRepository _jobs;
    private readonly string _connectionString;

    public HarnessColumnRoundTripTests(SqlServerFixture sql)
    {
        _connectionString = sql.ConnectionString;
        _jobs = new JobRepository(new DbConnectionFactory(sql.ConnectionString));
    }

    private async Task<AccessScope> SeedScopeAsync()
    {
        using var conn = new SqlConnection(_connectionString);
        var row = await conn.QueryFirstAsync<(string Id, string? DefaultTeamId)>(
            "SELECT TOP 1 Id, DefaultTeamId FROM Tenants ORDER BY CreatedAt");
        return AccessScope.SystemForTeam(row.Id, row.DefaultTeamId!);
    }

    private static Job NewJob() => new()
    {
        RepoUrl = "https://example.invalid/repo.git",
        Branch = "main",
        Prompt = "do the thing",
        Model = OrchestraDefaults.Model,
        ActorType = ActorTypes.User,
        Status = JobStatuses.Queued,
        Origin = Origins.Cli,
    };

    [RequiresDockerFact]
    public async Task Harness_And_AgentMode_RoundTrip()
    {
        var scope = await SeedScopeAsync();
        var job = NewJob();
        job.Harness = "orca-acp";
        job.AgentMode = AgentModes.Plan;

        await _jobs.CreateAsync(scope, job);

        var read = await _jobs.GetByIdAsync(scope, job.Id);
        Assert.NotNull(read);
        Assert.Equal("orca-acp", read!.Harness);
        Assert.Equal("plan", read.AgentMode);
    }

    [RequiresDockerFact]
    public async Task A_Job_Created_Without_Them_Reads_Back_Null()
    {
        // Every job that existed before migration 003, and every caller that has not been updated.
        // NULL must survive the round trip and must mean "the built-in harness, agent mode" —
        // if this ever came back as an empty string, the worker's registry lookup would take a
        // different branch than the one every existing job takes.
        var scope = await SeedScopeAsync();
        var job = NewJob();

        await _jobs.CreateAsync(scope, job);

        var read = await _jobs.GetByIdAsync(scope, job.Id);
        Assert.NotNull(read);
        Assert.Null(read!.Harness);
        Assert.Null(read.AgentMode);

        // …and NULL resolves to today's behavior at every point that has to interpret it.
        Assert.True(HarnessCatalog.IsKnown(read.Harness));
        Assert.Equal(AgentModes.Agent, AgentModes.OrDefault(read.AgentMode));
    }

    [RequiresDockerFact]
    public async Task An_Unknown_Harness_Is_Stored_As_Given()
    {
        // Deliberate: the API does not choose the worker image and cannot know what it has
        // installed, so it stores what it is given and the worker fails the job with the id
        // named. Rejecting here would be the API guessing. Same posture as Model.
        var scope = await SeedScopeAsync();
        var job = NewJob();
        job.Harness = "some-agent-this-image-has-never-heard-of";

        await _jobs.CreateAsync(scope, job);

        var read = await _jobs.GetByIdAsync(scope, job.Id);
        Assert.Equal("some-agent-this-image-has-never-heard-of", read!.Harness);
        Assert.False(HarnessCatalog.IsKnown(read.Harness));
    }
}
