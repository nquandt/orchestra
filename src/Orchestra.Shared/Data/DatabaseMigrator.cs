using DbUp;
using Microsoft.Extensions.Logging;

namespace Orchestra.Shared.Data;

public static class DatabaseMigrator
{
    public static void Migrate(string connectionString, ILogger? logger = null)
    {
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new ArgumentException("SQL Server connection string is required.", nameof(connectionString));

        logger?.LogInformation("Running database migrations (SQL Server)");

        var upgrader = DeployChanges.To
            .SqlDatabase(connectionString)
            .WithScriptsEmbeddedInAssembly(
                typeof(DatabaseMigrator).Assembly,
                s => s.StartsWith("Orchestra.Shared.Migrations.SqlServer.", StringComparison.OrdinalIgnoreCase))
            .LogToConsole()
            .Build();

        var result = upgrader.PerformUpgrade();

        if (!result.Successful)
        {
            logger?.LogError(result.Error, "Database migration failed");
            throw new Exception($"Database migration failed: {result.Error?.Message}", result.Error);
        }

        logger?.LogInformation("Database migrations complete. Scripts applied: {Count}",
            result.Scripts.Count());
    }
}
