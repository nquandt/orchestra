using Orchestra.Domain.Models;

namespace Orchestra.Api.Identity;

/// <summary>
/// The <see cref="AccessScope"/> for the current HTTP request.
///
/// <para>Two kinds of caller reach the API and neither can be ignored:</para>
/// <list type="bullet">
///   <item><b>Humans</b>, resolved through <see cref="ICurrentPrincipal"/> to a tenant and a principal.</item>
///   <item><b>Agents</b>, presenting a job-bound token. <see cref="ICurrentPrincipal"/> deliberately returns
///   null for these — treating a token's <c>sub</c> as an IdP subject would JIT-provision a bogus user —
///   so their scope is built from the validated token claims instead.</item>
/// </list>
///
/// <para>Returning null means "no scope", and a null scope must be a <b>refusal</b>, never a fallback to an
/// unscoped read. Endpoints that get null return 401; there is no scope that reads everything.</para>
/// </summary>
public interface IRequestScope
{
    /// <summary>The caller's scope, or null when the request has no resolvable tenant.</summary>
    Task<AccessScope?> GetAsync(CancellationToken ct = default);
}

public sealed class RequestScope : IRequestScope
{
    private readonly ICurrentPrincipal _principal;
    private readonly IAgentJobContext _agent;
    private AccessScope? _cached;
    private bool _resolved;

    public RequestScope(ICurrentPrincipal principal, IAgentJobContext agent)
    {
        _principal = principal;
        _agent = agent;
    }

    public async Task<AccessScope?> GetAsync(CancellationToken ct = default)
    {
        if (_resolved) return _cached;
        _resolved = true;

        // Agent tokens first: the token pins its tenant, and that claim is signed, so it is a stronger
        // statement about tenancy than anything the human path can produce.
        var agent = _agent.Current;
        if (agent is not null)
            return _cached = AccessScope.ForPrincipal(agent.TenantId, agent.AgentPrincipalId);

        var info = await _principal.GetAsync(ct);
        if (info is null) return _cached = null;

        // Team membership lands in phase 6 along with the endpoint permission rules; until then a
        // principal scope carries no teams, which is the restrictive reading rather than the permissive
        // one. Writes therefore need an explicit team — see AccessScope.ResolveWriteTeamId.
        return _cached = AccessScope.ForPrincipal(
            info.Tenant.Id,
            info.Principal.Id,
            teamIds: [],
            writeTeamId: info.Tenant.DefaultTeamId);
    }
}
