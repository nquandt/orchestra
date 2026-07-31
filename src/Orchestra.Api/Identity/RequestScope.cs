using Orchestra.Data;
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
    private readonly PrincipalRepository _principals;
    private AccessScope? _cached;
    private bool _resolved;

    public RequestScope(ICurrentPrincipal principal, IAgentJobContext agent, PrincipalRepository principals)
    {
        _principal = principal;
        _agent = agent;
        _principals = principals;
    }

    public async Task<AccessScope?> GetAsync(CancellationToken ct = default)
    {
        if (_resolved) return _cached;
        _resolved = true;

        // Agent tokens first: the token pins its tenant, and that claim is signed, so it is a stronger
        // statement about tenancy than anything the human path can produce.
        var agent = _agent.Current;
        if (agent is not null)
        {
            // An agent's reach comes from AgentGrants, not from team membership — agents are
            // deliberately not children of the hierarchy they act on (ADR-16 decision 4). Its scope
            // therefore carries no teams, and the read predicates resolve its access through the
            // AgentGrants branch instead.
            //
            // The job binding is carried too, because AgentGrants alone does not cover the agent's OWN
            // job: a human-started job is private, and private means creator-plus-shares. Without this
            // the sandbox gets a 404 on the job it was minted for. The claim is signed, so it is not a
            // widening — see AccessScope.BoundJobId.
            return _cached = AccessScope.ForAgent(agent.TenantId, agent.AgentPrincipalId, agent.JobId);
        }

        var info = await _principal.GetAsync(ct);
        if (info is null) return _cached = null;

        var memberships = await _principals.ListTeamMembershipsAsync(info.Tenant.Id, info.Principal.Id);
        var teamIds = memberships.Select(m => m.TeamId).ToArray();

        // New rows land in the caller's first team when they have one, and fall back to the tenant's
        // default team otherwise — which is what keeps a brand-new principal, provisioned just-in-time
        // and not yet on any team, able to create anything at all. ResolveWriteTeamId throws rather
        // than guessing if neither exists, because an un-teamed row is unreachable through team-scoped
        // reads and failing at the write beats creating a row nobody can see.
        return _cached = AccessScope.ForPrincipal(
            info.Tenant.Id,
            info.Principal.Id,
            teamIds: teamIds,
            writeTeamId: teamIds.FirstOrDefault() ?? info.Tenant.DefaultTeamId);
    }
}
