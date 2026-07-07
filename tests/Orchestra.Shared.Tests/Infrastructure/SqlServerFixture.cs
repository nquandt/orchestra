using Testcontainers.MsSql;
using Orchestra.Shared.Data;
using Xunit;

namespace Orchestra.Shared.Tests.Infrastructure;

/// <summary>
/// One SQL Server container per test collection. Runs DbUp migrations once at startup.
/// Requires Docker (local dev + CI).
/// </summary>
public sealed class SqlServerFixture : IAsyncLifetime
{
    private readonly MsSqlContainer _container = new MsSqlBuilder("mcr.microsoft.com/mssql/server:2022-latest").Build();

    public string ConnectionString { get; private set; } = string.Empty;

    public async Task InitializeAsync()
    {
        if (string.Equals(Environment.GetEnvironmentVariable("ORCHESTRA_SKIP_DOCKER"), "1", StringComparison.Ordinal))
        {
            ConnectionString = string.Empty;
            return;
        }

        await _container.StartAsync();
        ConnectionString = _container.GetConnectionString();
        DataServiceExtensions.RegisterDapperTypeHandlers();
        DatabaseMigrator.Migrate(ConnectionString);
    }

    public async Task DisposeAsync() => await _container.DisposeAsync();
}

[CollectionDefinition(Name)]
public sealed class SqlServerCollection : ICollectionFixture<SqlServerFixture>
{
    public const string Name = "SqlServer";
}
