using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// A principal's own preferences.
///
/// <para>Takes no <see cref="AccessScope"/>, and deliberately so: every method is keyed on a
/// principal id the caller must already hold, and callers pass the id of the <i>authenticated</i>
/// principal. There is no query here that can return another person's row, so scoping would add
/// ceremony without adding a rule. The endpoint layer is what guarantees the id is the caller's —
/// this class must never be handed one from a request body or route parameter.</para>
/// </summary>
public class UserPreferencesRepository
{
    private readonly IDbConnectionFactory _factory;

    public UserPreferencesRepository(IDbConnectionFactory factory) => _factory = factory;

    /// <summary>Null when the principal has never saved a preference — not an error, and not "off".</summary>
    public async Task<UserPreferences?> GetAsync(string principalId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<UserPreferences>(
            "SELECT * FROM UserPreferences WHERE PrincipalId = @PrincipalId",
            new { PrincipalId = principalId });
    }

    /// <summary>
    /// Create or update the principal's row.
    ///
    /// <para>Written as an explicit UPDATE-then-INSERT rather than MERGE: MERGE on SQL Server has
    /// enough documented correctness traps under concurrency that it is not worth it for two
    /// columns. The INSERT is guarded so a racing writer produces a duplicate-key that resolves to
    /// the same state, rather than a lost update.</para>
    /// </summary>
    public async Task SaveAsync(UserPreferences prefs)
    {
        using var conn = _factory.CreateConnection();
        var updated = await conn.ExecuteAsync(
            """
            UPDATE UserPreferences
               SET SessionAutoPush = @SessionAutoPush,
                   UpdatedAt = SYSUTCDATETIME()
             WHERE PrincipalId = @PrincipalId
            """,
            prefs);

        if (updated == 0)
        {
            await conn.ExecuteAsync(
                """
                INSERT INTO UserPreferences (PrincipalId, SessionAutoPush, UpdatedAt)
                SELECT @PrincipalId, @SessionAutoPush, SYSUTCDATETIME()
                 WHERE NOT EXISTS (SELECT 1 FROM UserPreferences WHERE PrincipalId = @PrincipalId)
                """,
                prefs);
        }
    }
}
