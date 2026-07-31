using System.Text.Json;
using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Api.Services;

/// <summary>Outcome of reconciling one repo's declarations.</summary>
/// <param name="Created">Slugs of identities newly created.</param>
/// <param name="Updated">Slugs of identities whose capabilities, grants, or limits changed.</param>
/// <param name="Disabled">Slugs disabled because their declaration disappeared from the repo.</param>
/// <param name="Warnings">Declarations ignored, each with the reason.</param>
public record ReconcileResult(
    IReadOnlyList<string> Created,
    IReadOnlyList<string> Updated,
    IReadOnlyList<string> Disabled,
    IReadOnlyList<string> Warnings);

/// <summary>
/// Reconciles declared agent identities from a repo's <c>.orchestra/agents/*.md</c> frontmatter
/// (spec/openspecs/access-control.md — "Agent identities — declarative").
///
/// Two properties this class exists to guarantee:
///
/// 1. <b>Placement decides authority.</b> Whether a declaration may be honoured is decided by
///    <see cref="DeclarationPlacement"/> from a server-determined <see cref="DeclarationOrigin"/>.
///    Nothing the submitting sandbox asserts about itself is trusted — in particular it cannot
///    claim to be the tenant's central config repo.
/// 2. <b>Disappearance disables, never deletes.</b> An identity's audit trail and job history must
///    outlive its declaration, and deletion would also orphan the Principals row that job rows
///    reference as their actor.
///
/// Every authority change here is audited, because the question six weeks from now is what an
/// agent was permitted to do at the time, which current-state grant tables cannot answer.
/// </summary>
public class AgentIdentityReconciler
{
    private readonly AgentIdentityRepository _identities;
    private readonly AuditRepository _audit;
    private readonly ILogger<AgentIdentityReconciler> _logger;

    public AgentIdentityReconciler(
        AgentIdentityRepository identities,
        AuditRepository audit,
        ILogger<AgentIdentityReconciler> logger)
    {
        _identities = identities;
        _audit = audit;
        _logger = logger;
    }

    public async Task<ReconcileResult> ReconcileAsync(
        AccessScope scope,
        DeclarationOrigin origin,
        IReadOnlyList<AgentIdentityDeclaration> declarations,
        string? actorPrincipalId,
        CancellationToken ct = default)
    {
        var created = new List<string>();
        var updated = new List<string>();
        var disabled = new List<string>();
        var warnings = new List<string>();

        var honoured = new List<AgentIdentityDeclaration>();
        foreach (var declaration in declarations)
        {
            if (string.IsNullOrWhiteSpace(declaration.Slug))
            {
                warnings.Add("An agent definition declares an identity but has no id — ignored.");
                continue;
            }

            var placement = DeclarationPlacement.Check(declaration, origin);
            if (!placement.Honoured)
            {
                // Ignored with a warning, never honoured — the mechanical half of "a repo must not
                // be able to declare authority beyond itself".
                warnings.Add(placement.Warning!);
                _logger.LogWarning(
                    "Agent identity declaration ignored for tenant {TenantId} from {RepoUrl}: {Reason}",
                    scope.TenantId, origin.RepoUrl, placement.Warning);
                continue;
            }

            var (_, unknownCaps) = Capabilities.Normalize(declaration.Capabilities);
            if (unknownCaps.Count > 0)
            {
                // Unknown capabilities are dropped rather than failing the whole declaration: a typo
                // must not be able to hold an entire repo's reconciliation hostage, and dropping
                // fails closed anyway.
                warnings.Add(
                    $"'{declaration.Slug}' lists unknown capabilities ({string.Join(", ", unknownCaps)}) — dropped.");
            }

            honoured.Add(declaration);
        }

        foreach (var declaration in honoured)
        {
            var existing = await _identities.GetBySlugAsync(scope, declaration.Slug);
            var sourceRef = AgentSourceRef.Format(origin.RepoUrl, origin.CommitSha, declaration.SourcePath);
            var caps = Capabilities.Normalize(declaration.Capabilities).Known;

            if (existing is null)
            {
                var principal = new Principal
                {
                    TenantId = scope.TenantId,
                    Kind = PrincipalKinds.Agent,
                    DisplayName = string.IsNullOrWhiteSpace(declaration.Name) ? declaration.Slug : declaration.Name,
                    Enabled = true,
                };

                var identity = new AgentIdentity
                {
                    PrincipalId = principal.Id,
                    TenantId = scope.TenantId,
                    Slug = declaration.Slug,
                    OwnerTeamId = ResolveOwnerTeam(declaration),
                    Source = AgentIdentitySources.Declared,
                    SourceRef = sourceRef,
                    Enabled = true,
                };
                identity.SetCapabilities(caps);

                await _identities.CreateAsync(scope, principal, identity);
                await ReplaceGrantsAsync(scope, identity.PrincipalId, declaration, origin, actorPrincipalId);
                await ApplyLimitsAsync(scope, identity.PrincipalId, declaration, actorPrincipalId);

                await AuditAsync(scope, actorPrincipalId, AuditActions.AgentIdentityCreated,
                    identity.PrincipalId, before: null,
                    after: new { identity.Slug, Capabilities = caps.OrderBy(c => c), identity.SourceRef });

                created.Add(declaration.Slug);
                continue;
            }

            if (!string.Equals(existing.Source, AgentIdentitySources.Declared, StringComparison.OrdinalIgnoreCase))
            {
                // A managed identity is the API-created escape hatch; a repo must not be able to
                // take it over by declaring its slug.
                warnings.Add(
                    $"'{declaration.Slug}' already exists as a managed identity — declaration ignored.");
                continue;
            }

            if (!AgentSourceRef.MatchesRepo(existing.SourceRef, origin.RepoUrl))
            {
                // Two repos declaring the same slug: first writer keeps it. Silently reassigning
                // would let any repo capture another repo's agent by name.
                warnings.Add(
                    $"'{declaration.Slug}' is already declared by another repo — declaration ignored.");
                continue;
            }

            var previousCaps = existing.GetCapabilities();
            var capsChanged = !previousCaps.SetEquals(caps);
            var wasDisabled = !existing.Enabled;

            existing.OwnerTeamId = ResolveOwnerTeam(declaration);
            existing.SourceRef = sourceRef;
            existing.SetCapabilities(caps);
            existing.Enabled = true;

            await _identities.UpdateAsync(scope, existing);
            if (wasDisabled)
                await _identities.SetEnabledAsync(scope, existing.PrincipalId, true);

            await ReplaceGrantsAsync(scope, existing.PrincipalId, declaration, origin, actorPrincipalId);
            await ApplyLimitsAsync(scope, existing.PrincipalId, declaration, actorPrincipalId);

            if (capsChanged)
            {
                await AuditAsync(scope, actorPrincipalId, AuditActions.AgentCapabilitiesChanged,
                    existing.PrincipalId,
                    before: new { Capabilities = previousCaps.OrderBy(c => c) },
                    after: new { Capabilities = caps.OrderBy(c => c), existing.SourceRef });
            }

            if (wasDisabled)
            {
                await AuditAsync(scope, actorPrincipalId, AuditActions.AgentEnabled,
                    existing.PrincipalId, before: null, after: new { existing.Slug, Reason = "redeclared" });
            }

            if (capsChanged || wasDisabled) updated.Add(declaration.Slug);
        }

        // Identities this repo used to declare and no longer does.
        var honouredSlugs = honoured.Select(d => d.Slug).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var previouslyDeclared = await _identities.ListDeclaredByRepoAsync(scope, origin.RepoUrl);
        foreach (var stale in previouslyDeclared)
        {
            if (honouredSlugs.Contains(stale.Slug) || !stale.Enabled) continue;

            await _identities.SetEnabledAsync(scope, stale.PrincipalId, false);
            await AuditAsync(scope, actorPrincipalId, AuditActions.AgentDisabled,
                stale.PrincipalId,
                before: new { Capabilities = stale.GetCapabilities().OrderBy(c => c), stale.SourceRef },
                after: new { Reason = "declaration removed from repo", origin.RepoUrl });

            _logger.LogInformation(
                "Disabled agent identity {Slug} for tenant {TenantId}: declaration removed from {RepoUrl}",
                stale.Slug, scope.TenantId, origin.RepoUrl);
            disabled.Add(stale.Slug);
        }

        return new ReconcileResult(created, updated, disabled, warnings);
    }

    /// <summary>
    /// Team scope carries the owning team; tenant and project scope do not. A team id supplied
    /// alongside a non-team scope is dropped rather than honoured.
    /// </summary>
    private static string? ResolveOwnerTeam(AgentIdentityDeclaration declaration) =>
        string.Equals(declaration.Scope, GrantScopeTypes.Team, StringComparison.OrdinalIgnoreCase)
            ? declaration.TeamId
            : null;

    /// <summary>
    /// Writes the grant implied by the declaration's scope. Declarative reconciliation owns the
    /// full grant set for a declared identity, so this replaces rather than appends — otherwise
    /// narrowing a declaration would leave the old, wider grant in place.
    /// </summary>
    private async Task ReplaceGrantsAsync(
        AccessScope scope,
        string agentPrincipalId,
        AgentIdentityDeclaration declaration,
        DeclarationOrigin origin,
        string? actorPrincipalId)
    {
        var scopeId = declaration.Scope switch
        {
            GrantScopeTypes.Project => origin.ProjectId,
            GrantScopeTypes.Team => declaration.TeamId,
            _ => null,
        };

        var grant = new AgentGrant
        {
            TenantId = scope.TenantId,
            AgentPrincipalId = agentPrincipalId,
            ScopeType = declaration.Scope.ToLowerInvariant(),
            ScopeId = scopeId,
            Role = declaration.Role.ToLowerInvariant(),
            GrantedByPrincipalId = actorPrincipalId,
        };

        // Reconciliation runs on every repo sync, so writing an audit event unconditionally would
        // bury real authority changes under a stream of no-op entries — and an append-only log that
        // nobody can read is not evidence. Compare first, and record only actual changes.
        var existing = (await _identities.ListGrantsAsync(scope, agentPrincipalId)).ToList();
        var unchanged = existing.Count == 1
            && string.Equals(existing[0].ScopeType, grant.ScopeType, StringComparison.OrdinalIgnoreCase)
            && string.Equals(existing[0].ScopeId, grant.ScopeId, StringComparison.Ordinal)
            && string.Equals(existing[0].Role, grant.Role, StringComparison.OrdinalIgnoreCase);

        if (unchanged) return;

        await _identities.ReplaceGrantsAsync(scope, agentPrincipalId, [grant]);

        foreach (var revoked in existing)
        {
            await AuditAsync(scope, actorPrincipalId, AuditActions.AgentGrantRevoked,
                agentPrincipalId,
                before: new { revoked.ScopeType, revoked.ScopeId, revoked.Role },
                after: null);
        }

        await AuditAsync(scope, actorPrincipalId, AuditActions.AgentGrantIssued,
            agentPrincipalId, before: null,
            after: new { grant.ScopeType, grant.ScopeId, grant.Role, Source = origin.RepoUrl });
    }

    private async Task ApplyLimitsAsync(
        AccessScope scope,
        string agentPrincipalId,
        AgentIdentityDeclaration declaration,
        string? actorPrincipalId)
    {
        if (!declaration.HasLimits) return;

        var limit = new SpendLimit
        {
            TenantId = scope.TenantId,
            SubjectType = SpendSubjectTypes.Principal,
            SubjectId = agentPrincipalId,
            PeriodDays = declaration.PeriodDays ?? 30,
            LimitUsd = declaration.LimitUsd,
            MaxJobsPerDay = declaration.MaxJobsPerDay,
            MaxConcurrentJobs = declaration.MaxConcurrentJobs,
            MaxTokensPerMinute = declaration.MaxTokensPerMinute,
        };

        // Same reason as grants: only record a real change, so the audit log stays readable.
        var existing = (await _identities.ListApplicableAsync(scope, agentPrincipalId))
            .FirstOrDefault(l =>
                string.Equals(l.SubjectType, SpendSubjectTypes.Principal, StringComparison.OrdinalIgnoreCase)
                && string.Equals(l.SubjectId, agentPrincipalId, StringComparison.Ordinal));

        var unchanged = existing is not null
            && existing.PeriodDays == limit.PeriodDays
            && existing.LimitUsd == limit.LimitUsd
            && existing.MaxJobsPerDay == limit.MaxJobsPerDay
            && existing.MaxConcurrentJobs == limit.MaxConcurrentJobs
            && existing.MaxTokensPerMinute == limit.MaxTokensPerMinute;

        if (unchanged) return;

        await _identities.UpsertLimitAsync(scope, limit);
        await AuditAsync(scope, actorPrincipalId,
            existing is null ? AuditActions.SpendLimitCreated : AuditActions.SpendLimitChanged,
            agentPrincipalId,
            before: existing is null
                ? null
                : new { existing.PeriodDays, existing.LimitUsd, existing.MaxJobsPerDay, existing.MaxConcurrentJobs, existing.MaxTokensPerMinute },
            after: new { limit.PeriodDays, limit.LimitUsd, limit.MaxJobsPerDay, limit.MaxConcurrentJobs, limit.MaxTokensPerMinute });
    }

    private async Task AuditAsync(
        AccessScope scope, string? actorPrincipalId, string action,
        string subjectId, object? before, object? after)
    {
        await _audit.AppendAsync(scope, new AuditEvent
        {
            TenantId = scope.TenantId,
            ActorType = actorPrincipalId is null ? ActorTypes.System : ActorTypes.User,
            ActorId = actorPrincipalId ?? SystemActors.Reconciler,
            Action = action,
            SubjectType = AuditSubjectTypes.AgentIdentity,
            SubjectId = subjectId,
            BeforeJson = before is null ? null : JsonSerializer.Serialize(before),
            AfterJson = after is null ? null : JsonSerializer.Serialize(after),
            Origin = Origins.Api,
        });
    }
}
