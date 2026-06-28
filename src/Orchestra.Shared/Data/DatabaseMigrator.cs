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

        // For SQL Server: pre-seed the DbUp journal for scripts that already ran via EF Core
        // so DbUp doesn't try to re-create existing tables
        if (!isSqlite)
        {
            EnsureDbUpJournalSeeded(connectionString, scriptFilter, logger);
        }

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

    /// <summary>
    /// Pre-seeds the DbUp SchemaVersions journal for scripts whose tables already exist
    /// (e.g. created by EF Core on initial deploy). This prevents DbUp from failing on
    /// "table already exists" when running against an existing database.
    /// </summary>
    private static void EnsureDbUpJournalSeeded(string connectionString, string scriptFilter, ILogger? logger)
    {
        try
        {
            using var conn = new SqlConnection(connectionString);
            conn.Open();

            // Create the SchemaVersions journal table if it doesn't exist
            using var createJournal = conn.CreateCommand();
            createJournal.CommandText = @"
                IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'SchemaVersions')
                BEGIN
                    CREATE TABLE SchemaVersions (
                        Id INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
                        ScriptName NVARCHAR(255) NOT NULL,
                        Applied DATETIME NOT NULL DEFAULT GETUTCDATE()
                    );
                END";
            createJournal.ExecuteNonQuery();

            // If Jobs table already exists, mark 001_initial.sql as applied
            using var checkJobs = conn.CreateCommand();
            checkJobs.CommandText = "SELECT COUNT(*) FROM sys.tables WHERE name = 'Jobs'";
            var jobsExist = (int)checkJobs.ExecuteScalar()! > 0;

            if (jobsExist)
                SeedScriptIfMissing(conn, scriptFilter, "001_initial.sql", logger);

            using var checkJobEvents = conn.CreateCommand();
            checkJobEvents.CommandText = "SELECT COUNT(*) FROM sys.tables WHERE name = 'JobEvents'";
            var jobEventsExist = (int)checkJobEvents.ExecuteScalar()! > 0;

            if (jobEventsExist)
                SeedScriptIfMissing(conn, scriptFilter, "002_add_jobevents.sql", logger);
        }
        catch (Exception ex)
        {
            logger?.LogWarning(ex, "Could not pre-seed DbUp journal — migration will proceed normally");
        }
    }

    private static void SeedScriptIfMissing(SqlConnection conn, string scriptFilter, string scriptFile, ILogger? logger)
    {
        var scriptName = $"{scriptFilter}{scriptFile}";
        using var checkSeeded = conn.CreateCommand();
        checkSeeded.CommandText = "SELECT COUNT(*) FROM SchemaVersions WHERE ScriptName = @name";
        checkSeeded.Parameters.Add(new SqlParameter("@name", scriptName));
        if ((int)checkSeeded.ExecuteScalar()! > 0)
            return;

        using var seed = conn.CreateCommand();
        seed.CommandText = "INSERT INTO SchemaVersions (ScriptName) VALUES (@name)";
        seed.Parameters.Add(new SqlParameter("@name", scriptName));
        seed.ExecuteNonQuery();
        logger?.LogInformation("Pre-seeded DbUp journal for existing DB: {Script}", scriptName);
    }

    private static bool IsConnectionStringSqlite(string connectionString) =>
        connectionString.StartsWith("Data Source=", StringComparison.OrdinalIgnoreCase)
        || connectionString.Contains(".db", StringComparison.OrdinalIgnoreCase)
        || connectionString.StartsWith("URI=", StringComparison.OrdinalIgnoreCase);
}
