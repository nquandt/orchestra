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
        typeof(TeamRepository),
        typeof(SessionShareRepository),
        typeof(ProjectGrantRepository),
    ];

    /// <summary>
    /// The readability predicate builders phase 6 added. Every one must degenerate to the bare tenant
    /// predicate for a System scope and must widen it for a Principal scope — see the two tests below.
    /// </summary>
    private static readonly string[] ReadPredicateBuilders =
        ["ProjectRead", "JobRead", "TaskRead", "JobEventRead", "RepoRead"];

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

    // ---------------------------------------------------------------------------------------------
    // Phase 6 structural rules
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void Every_read_predicate_still_leads_with_the_tenant()
    {
        // The row-level rules are additive. A predicate that stopped leading with TenantId would still
        // return correct rows for a single-tenant deployment and scan — or, worse, a rewrite that moved
        // the tenant term inside a disjunction would leak. Pinning the prefix catches both.
        var scopes = new[]
        {
            AccessScope.System("tenant01"),
            AccessScope.ForPrincipal("tenant01", "principal01", ["team01"]),
        };

        foreach (var scope in scopes)
        foreach (var name in ReadPredicateBuilders)
        {
            var sql = InvokeReadPredicate(name, scope, "x");
            Assert.StartsWith($"x.TenantId = @{ScopeSql.TenantParam}", sql.TrimStart(), StringComparison.Ordinal);
        }
    }

    [Fact]
    public void A_System_scope_read_predicate_is_exactly_the_tenant_predicate()
    {
        // AccessScope.System bypasses PRINCIPAL checks and only those (ADR-16 decision 6). If a phase-6
        // predicate leaked a visibility or membership term into the System branch, the Processor and
        // scheduler would silently stop seeing rows they must act on — a failure that shows up as jobs
        // mysteriously not progressing rather than as an error.
        var system = AccessScope.System("tenant01");

        foreach (var name in ReadPredicateBuilders)
            Assert.Equal(ScopeSql.Tenant("x"), InvokeReadPredicate(name, system, "x"));
    }

    [Fact]
    public void A_Principal_scope_read_predicate_actually_restricts()
    {
        // The mirror of the test above, and the one that would have caught a predicate accidentally
        // returning the tenant clause alone for everyone — which compiles, passes every existing test,
        // and is precisely the phase-5-style silent leak.
        var principal = AccessScope.ForPrincipal("tenant01", "principal01", ["team01"]);

        foreach (var name in ReadPredicateBuilders)
        {
            var sql = InvokeReadPredicate(name, principal, "x");
            Assert.NotEqual(ScopeSql.Tenant("x"), sql);
            Assert.Contains($"@{ScopeSql.PrincipalParam}", sql, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void Only_an_agent_scope_carries_a_job_binding()
    {
        // BoundJobId grants read of exactly one Jobs row on the strength of a signed job_id claim.
        // Nothing but an agent token can produce one: a human scope leaves it null, so the JobRead
        // branch referencing it compares Id to NULL and is inert. If ForPrincipal ever gained a way to
        // set it, that branch would become a way to name any row you like.
        Assert.Null(AccessScope.ForPrincipal("tenant01", "principal01", ["team01"]).BoundJobId);
        Assert.Null(AccessScope.System("tenant01").BoundJobId);
        Assert.Null(AccessScope.SystemForTeam("tenant01", "team01").BoundJobId);
        Assert.Equal("job_a", AccessScope.ForAgent("tenant01", "agent01", "job_a").BoundJobId);

        // A token with no job binding is refused at authentication; it must not be able to become a
        // scope with an empty binding, which would compare Id to '' rather than to NULL.
        Assert.Throws<ArgumentException>(() => AccessScope.ForAgent("tenant01", "agent01", ""));
        Assert.Throws<ArgumentException>(() => AccessScope.ForAgent("tenant01", "agent01", "   "));
    }

    [Fact]
    public void The_job_binding_branch_is_absent_from_a_System_job_read()
    {
        // Same reasoning as A_System_scope_read_predicate_is_exactly_the_tenant_predicate: a System
        // scope must never reference the binding parameter, or background work would start depending
        // on a value it never sets.
        var sql = ScopeSql.JobRead(AccessScope.System("tenant01"), "x");
        Assert.DoesNotContain($"@{ScopeSql.BoundJobParam}", sql, StringComparison.Ordinal);
    }

    [Fact]
    public void Every_OR_in_a_read_predicate_sits_inside_balanced_parentheses()
    {
        // Phase 5 nearly shipped a leak by AND-ing a tenant term onto `(A AND B) OR C`, leaving branch C
        // unscoped. The general rule is hard to assert, but the specific one is not: in every predicate
        // these builders emit, the tenant term must be followed by "AND (" and the parentheses must
        // balance — so no disjunction can ever escape the tenant conjunct.
        var principal = AccessScope.ForPrincipal("tenant01", "principal01", ["team01"]);

        foreach (var name in ReadPredicateBuilders)
        {
            var sql = InvokeReadPredicate(name, principal, "x");

            var afterTenant = sql[sql.IndexOf($"@{ScopeSql.TenantParam}", StringComparison.Ordinal)..];
            Assert.Contains("AND (", afterTenant.Replace("\r", "").Replace("\n", " "), StringComparison.Ordinal);

            Assert.Equal(sql.Count(c => c == '('), sql.Count(c => c == ')'));
        }
    }

    [Fact]
    public void Visibility_defaults_key_on_the_actor_rather_than_the_row_type()
    {
        // ADR-16 decision 7. A session is a Jobs row, so a single blanket default would necessarily be
        // wrong for one of the two cases: a person's transcript belongs private, while a private-by-
        // default agent transcript is an observability regression exactly when fleet supervision matters.
        Assert.Equal(Visibilities.Private, Visibilities.DefaultForActor(ActorTypes.User));
        Assert.Equal(Visibilities.Team, Visibilities.DefaultForActor(ActorTypes.Agent));
        Assert.Equal(Visibilities.Team, Visibilities.DefaultForActor(ActorTypes.System));

        // An unrecognised or absent actor type must not fall through to private: an unattended job
        // nobody can see is worse than one the team can.
        Assert.Equal(Visibilities.Team, Visibilities.DefaultForActor(null));
    }

    [Fact]
    public void Session_share_roles_stay_two_named_roles_rather_than_a_boolean()
    {
        // viewer watches; collaborator steers. The distinction carries a real precondition (a
        // collaborator must already hold project read, AQ-02), so collapsing it to a flag would lose
        // the place that precondition attaches to.
        Assert.Equal(["viewer", "collaborator"], ShareRoles.All);
        Assert.True(ShareRoles.IsCollaborator("collaborator"));
        Assert.False(ShareRoles.IsCollaborator("viewer"));
        Assert.Null(ShareRoles.Normalize("owner"));
    }

    [Fact]
    public void Local_dev_header_authentication_cannot_be_enabled_outside_Development()
    {
        // This seam authenticates anyone who sends a header, so the only thing standing between it and
        // a production credential bypass is this gate. Pinning it here means a later refactor that
        // "simplifies" it into a single config flag fails loudly rather than quietly.
        Assert.True(LocalDevAuthGate.ShouldEnable("Development", explicitlyEnabled: true));

        // Configuration alone is never sufficient — a deployed environment cannot opt in.
        Assert.False(LocalDevAuthGate.ShouldEnable("Production", explicitlyEnabled: true));
        Assert.False(LocalDevAuthGate.ShouldEnable("Staging", explicitlyEnabled: true));
        Assert.False(LocalDevAuthGate.ShouldEnable(null, explicitlyEnabled: true));

        // ...and Development alone is not sufficient either: it must be asked for explicitly.
        Assert.False(LocalDevAuthGate.ShouldEnable("Development", explicitlyEnabled: false));

        // The environment name is matched exactly. "DevelopmentSandbox" is not Development, and a
        // case-insensitive match would let "PRODUCTION-development" style names through.
        Assert.False(LocalDevAuthGate.ShouldEnable("DevelopmentSandbox", explicitlyEnabled: true));
        Assert.False(LocalDevAuthGate.ShouldEnable("development", explicitlyEnabled: true));
    }

    /// <summary>Calls one of the ScopeSql read-predicate builders by name.</summary>
    private static string InvokeReadPredicate(string name, AccessScope scope, string alias)
    {
        var method = typeof(ScopeSql).GetMethod(name, BindingFlags.Public | BindingFlags.Static)
            ?? throw new InvalidOperationException(
                $"ScopeSql.{name} is gone. If a read predicate was renamed or removed, update " +
                nameof(ReadPredicateBuilders) + " — do not delete the rule it was pinning.");

        return (string)method.Invoke(null, [scope, alias, ""])!;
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
