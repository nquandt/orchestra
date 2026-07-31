using Microsoft.AspNetCore.Http;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;

namespace Orchestra.Api.Identity;

/// <summary>Reads the current request's job-bound agent token, if it presented one.</summary>
public interface IAgentJobContext
{
    /// <summary>The validated agent identity for this request, or null when the caller is not an agent.</summary>
    AgentJobIdentity? Current { get; }

    /// <summary>True when this request was authenticated with a job-bound agent token.</summary>
    bool IsAgent { get; }
}

/// <summary>
/// Scoped accessor over the validated job-token claims.
///
/// This does no validation of its own — by the time it runs, the job-token scheme has verified the
/// signature, issuer, audience, lifetime, and the presence of tenant_id/job_id/token_kind. It only
/// projects those claims into a typed shape.
/// </summary>
public sealed class AgentJobContext : IAgentJobContext
{
    private readonly IHttpContextAccessor _httpContextAccessor;
    private AgentJobIdentity? _cached;
    private bool _resolved;

    public AgentJobContext(IHttpContextAccessor httpContextAccessor) =>
        _httpContextAccessor = httpContextAccessor;

    public bool IsAgent => Current is not null;

    public AgentJobIdentity? Current
    {
        get
        {
            if (_resolved) return _cached;
            _resolved = true;

            var user = _httpContextAccessor.HttpContext?.User;
            if (user?.Identity?.IsAuthenticated != true) return _cached = null;

            if (user.FindFirst(JobTokenClaims.TokenKind)?.Value != JobTokenClaims.AgentTokenKind)
                return _cached = null;

            var tenantId = user.FindFirst(JobTokenClaims.TenantId)?.Value;
            var jobId = user.FindFirst(JobTokenClaims.JobId)?.Value;
            var subject = user.FindFirst(JobTokenClaims.Subject)?.Value;

            if (string.IsNullOrEmpty(tenantId) || string.IsNullOrEmpty(jobId) || string.IsNullOrEmpty(subject))
                return _cached = null;

            var capabilities = user.FindAll(JobTokenClaims.Capability)
                .Select(c => c.Value)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);

            return _cached = new AgentJobIdentity(tenantId, jobId, subject, capabilities);
        }
    }
}
