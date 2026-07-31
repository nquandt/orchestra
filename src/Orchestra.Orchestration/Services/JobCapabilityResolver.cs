using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>The identity a job runs as, and the capability set that identity may exercise on it.</summary>
/// <param name="AgentPrincipalId">Subject of the minted token.</param>
/// <param name="Capabilities">The effective set: identity capabilities ∩ task role allowedActions.</param>
/// <param name="IdentitySlug">For logging and audit.</param>
public record ResolvedJobCapabilities(
    string AgentPrincipalId,
    IReadOnlySet<string> Capabilities,
    string IdentitySlug);

/// <summary>
/// The single authority for what a job's agent may do
/// (spec/openspecs/access-control.md — "Relationship to roles.md").
///
/// Effective permissions are the <b>intersection</b> of two different things:
/// <list type="bullet">
///   <item>the agent identity's capabilities — the durable, per-principal, auditable ceiling;</item>
///   <item>the task role's <c>allowedActions</c> — per-task intent.</item>
/// </list>
/// So a Reviewer role on an identity lacking <c>pr.merge</c> cannot merge regardless of the role,
/// and an identity holding <c>pr.merge</c> still cannot merge while running a Reviewer task.
///
/// This runs at mint time and again on every renewal, which is what makes revoking a capability
/// take effect on running jobs within one TTL.
/// </summary>
public class JobCapabilityResolver
{
    /// <summary>
    /// Slug of the identity used when a job's role declares no agent identity of its own.
    ///
    /// Without this, enabling governance would default-deny every job in a deployment where nothing
    /// has been declared yet — which is every deployment on the day this ships. The bootstrap
    /// identity is a real, auditable AgentIdentities row with an explicit capability set, not a
    /// bypass: it is visible in <c>GET /api/agents</c>, its capabilities are narrowable in
    /// configuration, and every job running under it is attributed to it.
    /// </summary>
    public const string DefaultBootstrapSlug = "default-worker";

    private readonly AgentIdentityRepository _identities;
    private readonly TaskRepository _tasks;
    private readonly IConfiguration _config;
    private readonly ILogger<JobCapabilityResolver> _logger;

    public JobCapabilityResolver(
        AgentIdentityRepository identities,
        TaskRepository tasks,
        IConfiguration config,
        ILogger<JobCapabilityResolver> logger)
    {
        _identities = identities;
        _tasks = tasks;
        _config = config;
        _logger = logger;
    }

    private string BootstrapSlug =>
        _config["Orchestra:Governance:BootstrapAgentSlug"] ?? DefaultBootstrapSlug;

    /// <summary>
    /// Capabilities granted to the bootstrap identity when it is first provisioned.
    ///
    /// Defaults to every capability EXCEPT <c>pr.merge</c>. That combination is deliberate: it
    /// preserves exactly what the shared worker credential could already do, so enabling governance
    /// is not a functional regression, while leaving default-deny in force on the one capability
    /// that actually gates factory autonomy. Everything else is recoverable; a bad merge is not.
    /// </summary>
    public IReadOnlySet<string> BootstrapCapabilities()
    {
        var configured = _config["Orchestra:Governance:BootstrapCapabilities"];
        if (!string.IsNullOrWhiteSpace(configured))
        {
            var (known, unknown) = Capabilities.Normalize(
                configured.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries));
            if (unknown.Count > 0)
                _logger.LogWarning(
                    "Orchestra:Governance:BootstrapCapabilities lists unknown capabilities: {Unknown}",
                    string.Join(", ", unknown));
            return known;
        }

        var defaults = new HashSet<string>(Capabilities.All, StringComparer.OrdinalIgnoreCase);
        defaults.Remove(Capabilities.PrMerge);
        return defaults;
    }

    /// <summary>
    /// Resolves the identity and effective capabilities for a job. Returns null when no identity can
    /// be resolved and none can be provisioned, which must be treated as a hard deny by the caller —
    /// never as "unrestricted".
    /// </summary>
    public async Task<ResolvedJobCapabilities?> ResolveAsync(
        AccessScope scope,
        Job job,
        CancellationToken ct = default)
    {
        // The task's RoleId is the agent-definition id, which is also the identity's slug — that is
        // what ties a declared identity to the work it governs.
        string? roleId = null;
        AgentTask? task = null;
        if (!string.IsNullOrEmpty(job.TaskId))
        {
            task = await _tasks.GetByIdAsync(scope, job.TaskId);
            roleId = task?.RoleId;
        }

        var identity = string.IsNullOrWhiteSpace(roleId)
            ? null
            : await _identities.GetBySlugAsync(scope, roleId!);

        if (identity is null)
        {
            identity = await GetOrCreateBootstrapAsync(scope, ct);
            if (identity is null) return null;
        }

        if (!identity.Enabled)
        {
            // A disabled identity is a hard deny, not a fallback to the bootstrap identity —
            // falling back would make disabling an identity a way to *widen* its authority.
            _logger.LogWarning(
                "Job {JobId}: agent identity {Slug} is disabled; no capabilities will be granted",
                job.Id, identity.Slug);
            return new ResolvedJobCapabilities(
                identity.PrincipalId,
                new HashSet<string>(StringComparer.OrdinalIgnoreCase),
                identity.Slug);
        }

        var identityCaps = identity.GetCapabilities();

        // Per-task intent narrows the ceiling. A role that declares no allowedActions expresses no
        // restriction, so the ceiling stands — it does not mean "deny everything", because the
        // ceiling is itself already default-deny.
        var roleCaps = RoleActions.ToCapabilities(ResolveAllowedActions(task));

        var effective = roleCaps is null
            ? new HashSet<string>(identityCaps, StringComparer.OrdinalIgnoreCase)
            : new HashSet<string>(identityCaps.Where(roleCaps.Contains), StringComparer.OrdinalIgnoreCase);

        _logger.LogDebug(
            "Job {JobId} resolved to identity {Slug} with effective capabilities [{Caps}]",
            job.Id, identity.Slug, string.Join(", ", effective.OrderBy(c => c)));

        return new ResolvedJobCapabilities(identity.PrincipalId, effective, identity.Slug);
    }

    /// <summary>
    /// Per-task intent from roles.md. The built-in roles are not yet backed by a stored
    /// <c>allowedActions</c> list (spec/roles.md documents them as design), so Reviewer's read-only
    /// intent is expressed here — this is the enforcement point ADR-16 promised it.
    /// </summary>
    private static IEnumerable<string>? ResolveAllowedActions(AgentTask? task)
    {
        var role = RoleRegistry.Resolve(task?.RoleId);
        if (role is null) return null;

        return role.Id switch
        {
            // "Your job is to review a pull request, not to implement. Do NOT modify, commit, or
            // push code." Previously prompt-only; now enforced by capability subtraction.
            RoleRegistry.ReviewerId => [RoleActions.ReadOnly, RoleActions.CommentPr, RoleActions.CreateTask],
            RoleRegistry.EngineerId => [RoleActions.WriteRepo, RoleActions.CreatePr, RoleActions.CommentPr, RoleActions.CreateTask],
            _ => null,
        };
    }

    /// <summary>
    /// Finds the bootstrap identity, creating it on first use. Concurrent first jobs race here, so a
    /// failed insert re-reads rather than propagating: the unique constraint on (TenantId, Slug)
    /// means the winner's row is the answer.
    /// </summary>
    private async Task<AgentIdentity?> GetOrCreateBootstrapAsync(AccessScope scope, CancellationToken ct)
    {
        var tenantId = scope.TenantId;
        var slug = BootstrapSlug;
        var existing = await _identities.GetBySlugAsync(scope, slug);
        if (existing is not null) return existing;

        var principal = new Principal
        {
            TenantId = tenantId,
            Kind = PrincipalKinds.Agent,
            DisplayName = "Default Worker",
            Enabled = true,
        };

        var identity = new AgentIdentity
        {
            PrincipalId = principal.Id,
            TenantId = tenantId,
            Slug = slug,
            Source = AgentIdentitySources.Managed,
            SourceRef = "bootstrap: Orchestra:Governance:BootstrapCapabilities",
            Enabled = true,
        };
        identity.SetCapabilities(BootstrapCapabilities());

        try
        {
            await _identities.CreateAsync(scope, principal, identity);
            _logger.LogInformation(
                "Provisioned bootstrap agent identity {Slug} for tenant {TenantId} with capabilities [{Caps}]",
                slug, tenantId, string.Join(", ", identity.GetCapabilities().OrderBy(c => c)));
            return identity;
        }
        catch (Exception ex)
        {
            var winner = await _identities.GetBySlugAsync(scope, slug);
            if (winner is not null) return winner;
            _logger.LogError(ex, "Failed to provision bootstrap agent identity for tenant {TenantId}", tenantId);
            return null;
        }
    }
}
