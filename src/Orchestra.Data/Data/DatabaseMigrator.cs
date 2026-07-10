using DbUp;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Logging;

namespace Orchestra.Data;

public static class DatabaseMigrator
{
    private const string ScriptPrefix = "Orchestra.Data.Migrations.SqlServer.";
    private const string LegacyScriptPrefix = "Orchestra.Shared.Migrations.SqlServer.";

    /// <summary>
    /// Optional existence probe per script file. When the probe returns true and the script
    /// is not yet in SchemaVersions, we pre-seed the journal (brownfield / ADR-13 rename).
    /// </summary>
    private static readonly (string File, string ExistsSql)[] SeedMarkers =
    [
        ("001_projects.sql", "SELECT 1 FROM sys.tables WHERE name = 'Projects'"),
        ("002_jobs.sql", "SELECT 1 FROM sys.tables WHERE name = 'Jobs'"),
        ("003_tasks.sql", "SELECT 1 FROM sys.tables WHERE name = 'Tasks'"),
        ("004_jobevents.sql", "SELECT 1 FROM sys.tables WHERE name = 'JobEvents'"),
        ("005_indexes.sql", "SELECT 1 FROM sys.indexes WHERE name = 'IX_Jobs_Status'"),
        ("006_seed_projects.sql", "SELECT 1 FROM Projects WHERE Id = '000000000000'"),
        // 007–010 are idempotent UPDATEs; seed when core schema is present (established DB).
        ("007_default_model_deepseek.sql",
            "SELECT 1 FROM sys.tables WHERE name = 'Projects'"),
        ("008_default_model_gpt54nano.sql",
            "SELECT 1 FROM sys.tables WHERE name = 'Projects'"),
        ("009_status_strings.sql",
            "SELECT 1 FROM sys.tables WHERE name = 'Jobs'"),
        ("010_default_branch_sentinel.sql",
            "SELECT 1 FROM sys.tables WHERE name = 'Jobs'"),
    ];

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
                s => s.StartsWith(ScriptPrefix, StringComparison.OrdinalIgnoreCase))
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
    /// Pre-seeds DbUp SchemaVersions for scripts already applied outside the current journal
    /// (EF Core era, Orchestra.Shared embedded names, or ADR-13 assembly rename).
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

            MigrateLegacyJournalEntries(conn, logger);
            SeedMarkersForExistingSchema(conn, logger);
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

    private static void SeedMarkersForExistingSchema(SqlConnection conn, ILogger? logger)
    {
        foreach (var (file, existsSql) in SeedMarkers)
        {
            var scriptName = ScriptPrefix + file;
            if (JournalContains(conn, scriptName))
                continue;

            if (!SchemaMarkerExists(conn, existsSql))
                continue;

            InsertJournalEntry(conn, scriptName);
            logger?.LogInformation("Pre-seeded DbUp journal for existing schema: {Script}", scriptName);
        }
    }

    private static bool JournalContains(SqlConnection conn, string scriptName)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT COUNT(1) FROM SchemaVersions WHERE ScriptName = @name";
        cmd.Parameters.AddWithValue("@name", scriptName);
        return (int)cmd.ExecuteScalar()! > 0;
    }

    private static bool SchemaMarkerExists(SqlConnection conn, string existsSql)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = existsSql;
        var result = cmd.ExecuteScalar();
        return result is not null && result != DBNull.Value;
    }

    private static void InsertJournalEntry(SqlConnection conn, string scriptName)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "INSERT INTO SchemaVersions (ScriptName) VALUES (@name)";
        cmd.Parameters.AddWithValue("@name", scriptName);
        cmd.ExecuteNonQuery();
    }
}
