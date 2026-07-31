using System.Reflection;
using System.Text.RegularExpressions;
using Orchestra.Data;
using Orchestra.Domain.Models;
using Xunit;

namespace Orchestra.Shared.Tests;

/// <summary>
/// Structural guarantees for phase 5 (spec/openspecs/access-control.md, ADR-16).
///
/// These are checks the access-control handoff called out as "worth automating rather than reviewing
/// by eye" — each one is a rule that a reviewer would have to re-verify on every future PR, and each
/// one fails silently in production rather than loudly in a test if it regresses.
/// </summary>
public class AccessScopeConformanceTests
{
    /// <summary>
    /// Repositories whose every method must be scoped.
    ///
    /// <see cref="PrincipalRepository"/>, <see cref="TenantRepository"/>, and
    /// <see cref="SystemScopeFactory"/> are deliberately absent: they run <i>before</i> a scope exists
    /// (they are what builds one), so requiring a scope there would be circular. That exemption is
    /// documented on each type, and this list is the place it is enforced — adding a repository here
    /// is a decision, not an oversight.
    /// </summary>
    private static readonly Type[] ScopedRepositories =
    [
        typeof(JobRepository),
        typeof(TaskRepository),
        typeof(ProjectRepository),
        typeof(RepoRepository),
        typeof(JobEventRepository),
        typeof(AgentIdentityRepository),
    ];

    [Fact]
    public void Every_public_repository_method_takes_an_AccessScope_first()
    {
        var offenders = new List<string>();

        foreach (var type in ScopedRepositories)
        {
            var methods = type.GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly);
            foreach (var m in methods)
            {
                if (m.IsSpecialName) continue;   // property accessors

                var first = m.GetParameters().FirstOrDefault();
                if (first?.ParameterType != typeof(AccessScope))
                    offenders.Add($"{type.Name}.{m.Name}");
            }
        }

        Assert.True(offenders.Count == 0,
            "Every repository method must take an AccessScope as its first parameter (invariant I-3) — " +
            "an unscoped query must not compile. Unscoped: " + string.Join(", ", offenders));
    }

    [Fact]
    public void AuditRepository_exposes_no_update_or_delete_path()
    {
        // The audit log is evidence. Its trustworthiness rests entirely on being append-only, and
        // nothing but this test stops a well-meaning "cleanup" method from being added later.
        var methods = typeof(AuditRepository)
            .GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Where(m => !m.IsSpecialName)
            .Select(m => m.Name)
            .ToArray();

        var mutating = methods.Where(n =>
            n.Contains("Update", StringComparison.OrdinalIgnoreCase) ||
            n.Contains("Delete", StringComparison.OrdinalIgnoreCase) ||
            n.Contains("Remove", StringComparison.OrdinalIgnoreCase) ||
            n.Contains("Purge", StringComparison.OrdinalIgnoreCase)).ToArray();

        Assert.True(mutating.Length == 0,
            "AuditEvents and PlatformAuditEvents are append-only. Found: " + string.Join(", ", mutating));
    }

    [Fact]
    public void AccessScope_cannot_be_constructed_without_a_tenant()
    {
        // Invariant I-2: the tenant predicate runs in both shared and dedicated mode. A scope with no
        // tenant would be a scope that reads everything, which is the thing this design exists to
        // make unrepresentable.
        Assert.Throws<ArgumentException>(() => AccessScope.System(""));
        Assert.Throws<ArgumentException>(() => AccessScope.System("   "));
        Assert.Throws<ArgumentException>(() => AccessScope.ForPrincipal("tenant01", ""));
    }

    [Fact]
    public void A_constructed_entity_cannot_be_used_as_a_scope_source()
    {
        // AccessScope.Of is safe only because the entity was *loaded* through a scope. An entity that
        // was merely constructed carries no tenant, and silently treating that as "some tenant" is
        // precisely the bug this guard exists to make impossible.
        Assert.Throws<InvalidOperationException>(() => AccessScope.Of(new Job()));
        Assert.Throws<InvalidOperationException>(() => AccessScope.Of(new AgentTask()));
    }

    [Fact]
    public void A_write_with_no_resolvable_team_is_refused_rather_than_guessed()
    {
        // An un-teamed row is unreachable through team-scoped reads. Failing loudly at the write beats
        // creating a row that nobody can subsequently see.
        var systemScope = AccessScope.System("tenant01");
        Assert.Throws<InvalidOperationException>(() => systemScope.ResolveWriteTeamId(null));

        // The entity's own team wins when it has one (inherited from its parent)...
        Assert.Equal("team-from-parent", systemScope.ResolveWriteTeamId("team-from-parent"));

        // ...and the scope's write team is the fallback.
        Assert.Equal("team-default", AccessScope.SystemForTeam("tenant01", "team-default").ResolveWriteTeamId(null));
    }

    [Fact]
    public void Every_composite_index_on_a_tenant_owned_table_leads_with_TenantId()
    {
        // Denormalizing TenantId onto every table only pays off if it is the leading index column;
        // otherwise the scoped read — which is now every read — scans.
        var sql = ReadBaselineSql();

        // Tables with no TenantId of their own are exempt: Tenants is the root of the hierarchy.
        var exemptTables = new[] { "Tenants" };

        var offenders = new List<string>();
        foreach (Match m in Regex.Matches(sql,
            @"CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?<name>\w+)\s+ON\s+(?<table>\w+)\s*\((?<cols>[^)]*)\)",
            RegexOptions.IgnoreCase))
        {
            var table = m.Groups["table"].Value;
            var name = m.Groups["name"].Value;
            if (exemptTables.Contains(table, StringComparer.OrdinalIgnoreCase)) continue;

            var cols = m.Groups["cols"].Value
                .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Select(c => c.Split(' ')[0])
                .ToArray();

            if (cols.Length < 2) continue;   // single-column indexes carry no ordering claim

            if (!string.Equals(cols[0], "TenantId", StringComparison.OrdinalIgnoreCase))
                offenders.Add($"{name} on {table} leads with {cols[0]}");
        }

        Assert.True(offenders.Count == 0,
            "Composite indexes on tenant-owned tables must lead with TenantId. Offenders: " +
            string.Join("; ", offenders));
    }

    [Fact]
    public void No_tenant_owned_table_keeps_a_transitional_tenancy_default()
    {
        // Debt D-1: the baseline briefly carried DEFAULT 'seedtenant01' / 'seedteam0001' so that NOT
        // NULL held while the repositories did not yet supply tenancy. Phase 5 makes tenancy a
        // compile-time requirement, so a surviving default would silently absorb a write that forgot
        // it — landing another tenant's row in the seed tenant instead of failing.
        var sql = ReadBaselineSql();

        // The seed tenant and team are still referenced by the seed INSERTs at the bottom of the
        // baseline, which is correct — what must not survive is a DEFAULT that silently supplies them
        // to a write that forgot its tenancy.
        Assert.DoesNotContain("DEFAULT 'seedtenant01'", sql, StringComparison.Ordinal);
        Assert.DoesNotContain("DEFAULT 'seedteam0001'", sql, StringComparison.Ordinal);
    }

    /// <summary>The baseline is an embedded resource; read it from the Data assembly rather than by path.</summary>
    private static string ReadBaselineSql()
    {
        var assembly = typeof(DbConnectionFactory).Assembly;
        var name = assembly.GetManifestResourceNames()
            .Single(n => n.EndsWith("001_baseline.sql", StringComparison.OrdinalIgnoreCase));

        using var stream = assembly.GetManifestResourceStream(name)!;
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }
}
