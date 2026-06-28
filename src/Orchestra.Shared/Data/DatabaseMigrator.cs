using DbUp;
using DbUp.Engine;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Logging;

namespace Orchestra.Shared.Data;

public static class DatabaseMigrator
{
    public static void Migrate(string connectionString, ILogger? logger = null)
    {
        var isSqlite = IsConnectionStringSqlite(connectionString);
        var scriptFilter = isSqlite
            ? "Orchestra.Shared.Migrations.Sqlite."
            : "Orchestra.Shared.Migrations.SqlServer.";

        logger?.LogInformation("Running database migrations ({Provider})", isSqlite ? "SQLite" : "SQL Server");

        var builder = isSqlite
            ? DeployChanges.To.SQLiteDatabase(connectionString)
            : DeployChanges.To.SqlDatabase(connectionString);

        var upgrader = builder
            .WithScriptsEmbeddedInAssembly(
                typeof(DatabaseMigrator).Assembly,
                s => s.StartsWith(scriptFilter, StringComparison.OrdinalIgnoreCase))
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

    private static bool IsConnectionStringSqlite(string connectionString) =>
        connectionString.StartsWith("Data Source=", StringComparison.OrdinalIgnoreCase)
        || connectionString.Contains(".db", StringComparison.OrdinalIgnoreCase)
        || connectionString.StartsWith("URI=", StringComparison.OrdinalIgnoreCase);
}
