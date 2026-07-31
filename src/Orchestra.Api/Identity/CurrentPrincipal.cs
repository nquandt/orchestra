using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Orchestra.Data;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;

namespace Orchestra.Api.Identity;

/// <summary>
/// Resolves the current authenticated principal, tenant, and user, cached for the request lifetime.
///
/// Resolution algorithm (spec requirement section "Deliverable 1 — `ICurrentPrincipal`"):
/// 1. Return null if no authenticated user (HttpContext.User).
/// 2. ResolveAsync the claims via ITenantIdentityResolver. Return null if no subject.
/// 3. Determine the tenant in precedence:
///    a. If IdpTenantId is non-null and GetByIdpTenantIdAsync matches — that tenant.
///    b. Otherwise check FindTenantIdBySubjectAsync (the one tenant-unscoped query).
///    c. Otherwise default to Orchestra:Tenancy:DefaultTenantId, defaulting to "seedtenant01".
///       (TODO(phase 7): placeholder for invite-acceptance flow; remove before shared host.)
/// 4. Dedicated-mode check: if IsDedicated and tenant != pinned, hard reject (401).
/// 5. If tenant.Status != active, return null (hard deny).
/// 6. Look up principal via GetUserByIdpSubjectAsync. If absent, JIT-provision with race handling.
/// 7. If principal.Enabled is false, return null (hard deny).
/// 8. Fire-and-forget-safe TouchLastSeenAsync.
/// </summary>
public sealed class CurrentPrincipal : ICurrentPrincipal
{
    private readonly IHttpContextAccessor _httpContextAccessor;
    private readonly ITenantIdentityResolver _resolver;
    private readonly TenantRepository _tenantRepository;
    private readonly PrincipalRepository _principalRepository;
    private readonly TenancyOptions _tenancyOptions;
    private readonly ILogger<CurrentPrincipal> _logger;

    /// <summary>
    /// Cached result: the resolved principal, tenant, and user for this request.
    /// Set to the marker value to indicate "we already tried and got null".
    /// </summary>
    private CurrentPrincipalInfo? _cached;
    private bool _cacheResolved = false;

    public CurrentPrincipal(
        IHttpContextAccessor httpContextAccessor,
        ITenantIdentityResolver resolver,
        TenantRepository tenantRepository,
        PrincipalRepository principalRepository,
        TenancyOptions tenancyOptions,
        ILogger<CurrentPrincipal> logger)
    {
        _httpContextAccessor = httpContextAccessor;
        _resolver = resolver;
        _tenantRepository = tenantRepository;
        _principalRepository = principalRepository;
        _tenancyOptions = tenancyOptions;
        _logger = logger;
    }

    public async Task<CurrentPrincipalInfo?> GetAsync(CancellationToken ct)
    {
        // Return cached result if we've already resolved (or attempted to resolve) in this scope.
        if (_cacheResolved)
            return _cached;

        _cacheResolved = true;

        var httpContext = _httpContextAccessor.HttpContext;
        if (httpContext?.User == null)
        {
            _logger.LogDebug("No HttpContext.User; unauthenticated request");
            return _cached = null;
        }

        // Step 1: Return null if no authenticated user.
        if (!httpContext.User.Identity?.IsAuthenticated ?? true)
        {
            _logger.LogDebug("HttpContext.User not authenticated");
            return _cached = null;
        }

        // Step 1b: An agent job token is not a human identity. Without this guard, resolution would
        // treat the token's `sub` (an agent principal id) as an identity-provider subject and
        // JIT-provision a *user* principal for the agent on its first API call — inventing a human
        // that does not exist and attributing the agent's work to it. Agent requests are read
        // through IAgentJobContext instead.
        if (httpContext.User.FindFirst(JobTokenClaims.TokenKind)?.Value == JobTokenClaims.AgentTokenKind)
        {
            _logger.LogDebug("Request authenticated with a job-bound agent token; no user principal to resolve");
            return _cached = null;
        }

        // Step 2: Resolve claims. Return null if no subject.
        var resolved = await _resolver.ResolveAsync(httpContext.User, ct);
        if (resolved == null)
        {
            _logger.LogDebug("Identity resolver returned null (no subject)");
            return _cached = null;
        }

        // Step 3: Determine the tenant in precedence.
        Tenant? tenant = null;

        // Step 3a: If IdpTenantId is non-null and matches a tenant, use it.
        if (resolved.IdpTenantId != null)
        {
            tenant = await _tenantRepository.GetByIdpTenantIdAsync(resolved.IdpTenantId);
            if (tenant != null)
            {
                _logger.LogDebug("Tenant resolved via IdpTenantId");
            }
        }

        // Step 3b: Otherwise, check if this subject already has a Users row.
        if (tenant == null)
        {
            var tenantId = await _principalRepository.FindTenantIdBySubjectAsync(resolved.Subject);
            if (tenantId != null)
            {
                tenant = await _tenantRepository.GetByIdAsync(tenantId);
                if (tenant != null)
                {
                    _logger.LogDebug("Tenant resolved via existing subject");
                }
            }
        }

        // Step 3c: Otherwise fall back to the configured default tenant.
        //
        // SHARED MODE ONLY. This must never run in dedicated mode: the fallback yields the pinned
        // tenant, which would then trivially satisfy the step-4 pin check below — admitting a token
        // that matched no tenant into the pinned tenant's data. In dedicated mode an unresolved
        // token is a hard deny instead (invariants I-2 and I-4).
        if (tenant == null && !_tenancyOptions.IsDedicated)
        {
            var defaultTenantId = _tenancyOptions.TenantId
                ?? "seedtenant01"; // TODO(phase 7): placeholder for invite-acceptance flow
            tenant = await _tenantRepository.GetByIdAsync(defaultTenantId);
            if (tenant == null)
                _logger.LogError("Default tenant {TenantId} not found", defaultTenantId);
            else
                _logger.LogDebug("Tenant resolved via default configuration");
        }

        if (tenant == null)
        {
            _logger.LogWarning("Token resolved to no known tenant; denying access");
            return _cached = null;
        }

        // Step 4: Dedicated-mode pin check. Defence in depth — the primary rejection happens at
        // authentication time in AuthSetupExtensions, before any handler runs.
        if (_tenancyOptions.IsDedicated && tenant.Id != _tenancyOptions.TenantId)
        {
            _logger.LogWarning(
                "Dedicated-mode rejection: token resolved to tenant {ResolvedTenant} but deployment is pinned to {PinnedTenant}",
                tenant.Id, _tenancyOptions.TenantId);
            return _cached = null;
        }

        // Step 5: Check tenant status.
        if (tenant.Status != TenantStatuses.Active)
        {
            _logger.LogWarning("Tenant {TenantId} is not active (status: {Status}); denying access", tenant.Id, tenant.Status);
            return _cached = null;
        }

        // Step 6: Look up or JIT-provision the principal.
        var userRow = await _principalRepository.GetUserByIdpSubjectAsync(tenant.Id, resolved.Subject);

        if (userRow == null)
        {
            // JIT-provision: create a Principal and User. Handle the race where two concurrent
            // first requests both try to insert (one will win, one will fail on the unique constraint).
            var displayName = resolved.DisplayName ?? resolved.Email ?? resolved.Subject;
            var principal = new Principal
            {
                Id = Guid.NewGuid().ToString("N")[..12],
                TenantId = tenant.Id,
                Kind = PrincipalKinds.User,
                DisplayName = displayName,
                Enabled = true,
                CreatedAt = DateTime.UtcNow
            };

            var user = new User
            {
                PrincipalId = principal.Id,
                TenantId = tenant.Id,
                IdpSubject = resolved.Subject,
                Email = resolved.Email,
                LastSeenAt = DateTime.UtcNow
            };

            try
            {
                await _principalRepository.CreateUserPrincipalAsync(principal, user, tenant.DefaultTeamId);
                _logger.LogInformation("JIT-provisioned user principal {PrincipalId} for subject {Subject}", principal.Id, resolved.Subject);
                userRow = (principal, user);
            }
            catch (Exception ex)
            {
                // The expected failure here is the UNIQUE(TenantId, IdpSubject) violation from a
                // concurrent first request winning the race. Rather than sniffing a provider-specific
                // error number (which would not survive the Turso port), just re-read: if a row now
                // exists, the race is what happened and the winner's row is the answer.
                userRow = await _principalRepository.GetUserByIdpSubjectAsync(tenant.Id, resolved.Subject);
                if (userRow == null)
                {
                    _logger.LogError(ex, "Failed to JIT-provision principal for subject {Subject}", resolved.Subject);
                    return _cached = null;
                }

                _logger.LogDebug("JIT provision race resolved; using the winning row for subject {Subject}", resolved.Subject);
            }
        }

        var (retrievedPrincipal, retrievedUser) = userRow.Value;

        // Step 7: Check principal.Enabled.
        if (!retrievedPrincipal.Enabled)
        {
            _logger.LogWarning("Principal {PrincipalId} is disabled; denying access", retrievedPrincipal.Id);
            return _cached = null;
        }

        // Step 8: Refresh LastSeenAt. Awaited rather than fire-and-forget — it is one indexed UPDATE,
        // and detaching it from the request scope risks the scoped repository being disposed mid-flight.
        // A failure here must never fail the request.
        try
        {
            await _principalRepository.TouchLastSeenAsync(tenant.Id, retrievedPrincipal.Id);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to update LastSeenAt for principal {PrincipalId}", retrievedPrincipal.Id);
        }

        return _cached = new CurrentPrincipalInfo(tenant, retrievedPrincipal, retrievedUser);
    }
}
