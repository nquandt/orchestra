using DbUp;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Logging;

namespace Orchestra.Data;

public static class DatabaseMigrator
{
    private const string ScriptPrefix = "Orchestra.Data.Migrations.SqlServer.";
    private const string LegacyScriptPrefix = "Orchestra.Shared.Migrations.SqlServer.";

    public static void Migrate(string connectionString, ILogger? logger = null)
    {
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new ArgumentException("SQL Server connection string is required.", nameof(connectionString));

        logger?.LogInformation("Running database migrations (SQL Server)");

        EnsureDbUpJournalSeeded(connectionString, logger);

        var upgrader = DeployChanges.To
            .SqlDatabase(connectionString)
            .WithScriptsEmbeddedInAssembly(
                typeof(DatabaseMigrator).Assembly,
                // The archive/ exclusion is belt-and-braces with the csproj EmbeddedResource
                // exclusion: an archived script would otherwise still match ScriptPrefix as
                // "Orchestra.Data.Migrations.SqlServer.archive.001_projects.sql" and run.
                s => s.StartsWith(ScriptPrefix, StringComparison.OrdinalIgnoreCase)
                     && !s.Contains(".archive.", StringComparison.OrdinalIgnoreCase))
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
    /// Ensures the DbUp journal table exists and rewrites journal entries left behind by the
    /// ADR-13 assembly rename (Orchestra.Shared → Orchestra.Data embedded resource names).
    /// </summary>
    private static void EnsureDbUpJournalSeeded(string connectionString, ILogger? logger)
    {
        try
        {
            using var conn = new SqlConnection(connectionString);
            conn.Open();

            using (var createJournal = conn.CreateCommand())
            {
                createJournal.CommandText = """
                    IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'SchemaVersions')
                    BEGIN
                        CREATE TABLE SchemaVersions (
                            Id INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
                            ScriptName NVARCHAR(255) NOT NULL,
                            Applied DATETIME NOT NULL CONSTRAINT DF_SchemaVersions_Applied DEFAULT GETUTCDATE()
                        );
                    END
                    """;
                createJournal.ExecuteNonQuery();
            }

            // Note: brownfield journal pre-seeding was removed with the ADR-16 baseline reset.
            // It existed to mark 001..010 as already-applied on databases predating DbUp; the
            // baseline replaces that chain outright and only ever runs against an empty database,
            // so probing for pre-existing tables would now mean the opposite of what it used to.
            MigrateLegacyJournalEntries(conn, logger);
        }
        catch (Exception ex)
        {
            logger?.LogWarning(ex, "Could not pre-seed DbUp journal — migration will proceed normally");
        }
    }

    private static void MigrateLegacyJournalEntries(SqlConnection conn, ILogger? logger)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = """
            UPDATE sv
            SET ScriptName = REPLACE(sv.ScriptName, @legacy, @current)
            FROM SchemaVersions sv
            WHERE sv.ScriptName LIKE @legacyPattern
              AND NOT EXISTS (
                  SELECT 1 FROM SchemaVersions x
                  WHERE x.ScriptName = REPLACE(sv.ScriptName, @legacy, @current)
              )
            """;
        cmd.Parameters.AddWithValue("@legacy", LegacyScriptPrefix);
        cmd.Parameters.AddWithValue("@current", ScriptPrefix);
        cmd.Parameters.AddWithValue("@legacyPattern", LegacyScriptPrefix + "%");

        var updated = cmd.ExecuteNonQuery();
        if (updated > 0)
            logger?.LogInformation("Migrated {Count} legacy DbUp journal entries ({From} → {To})",
                updated, LegacyScriptPrefix, ScriptPrefix);
    }

}
