using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Api.Services;

/// <summary>A refused create, carrying the limit that was hit and when it resets.</summary>
/// <param name="LimitName">Which control refused — named so the caller can act rather than guess.</param>
/// <param name="Message">Human-readable explanation.</param>
/// <param name="ResetAt">When the window rolls over; null for limits with no reset (concurrency).</param>
public record CapBreach(string LimitName, string Message, DateTime? ResetAt);

/// <summary>
/// Spend and rate enforcement at job and session creation, before a sandbox is provisioned
/// (spec/openspecs/access-control.md — "Spend and rate caps").
///
/// This layers onto, and does not replace, the concurrency caps in SchedulerPolicy: those are
/// throughput controls, these are budget and rate controls.
/// </summary>
public class SpendLimitEnforcer
{
    /// <summary>
    /// Per-job cost estimate used for the in-flight commitment term. A product-level input, not an
    /// engineering constant — the handoff lists it among the calls that need real job-cost
    /// distribution data. The default is deliberately conservative: under-estimating re-opens the
    /// overshoot this term exists to prevent.
    /// </summary>
    public const decimal DefaultEstimatedJobCostUsd = 0.50m;

    private readonly AgentIdentityRepository _identities;
    private readonly JobRepository _jobs;
    private readonly AuditRepository _audit;
    private readonly IConfiguration _config;
    private readonly ILogger<SpendLimitEnforcer> _logger;

    public SpendLimitEnforcer(
        AgentIdentityRepository identities,
        JobRepository jobs,
        AuditRepository audit,
        IConfiguration config,
        ILogger<SpendLimitEnforcer> logger)
    {
        _identities = identities;
        _jobs = jobs;
        _audit = audit;
        _config = config;
        _logger = logger;
    }

    private decimal EstimatedJobCostUsd =>
        decimal.TryParse(_config["Orchestra:Governance:EstimatedJobCostUsd"], out var configured) && configured > 0
            ? configured
            : DefaultEstimatedJobCostUsd;

    /// <summary>
    /// Checks every applicable limit before a job or session is created.
    /// Returns null when creation may proceed, or the breach to refuse with.
    ///
    /// Every breach is audited whether refused or not, because "was this agent stopped, and by
    /// what" is the question an investigation asks and current-state tables cannot answer.
    /// </summary>
    public async Task<CapBreach?> CheckAsync(
        string tenantId,
        string? actorPrincipalId,
        IEnumerable<string>? teamIds = null,
        CancellationToken ct = default)
    {
        var limits = (await _identities.ListApplicableAsync(tenantId, actorPrincipalId, teamIds)).ToList();
        if (limits.Count == 0) return null;

        foreach (var limit in limits)
        {
            var breach = await EvaluateAsync(tenantId, actorPrincipalId, limit, ct);
            if (breach is null) continue;

            await AuditBreachAsync(tenantId, actorPrincipalId, limit, breach);
            _logger.LogWarning(
                "Cap breach for tenant {TenantId} actor {ActorId}: {LimitName} — {Message}",
                tenantId, actorPrincipalId ?? "(none)", breach.LimitName, breach.Message);
            return breach;
        }

        return null;
    }

    private async Task<CapBreach?> EvaluateAsync(
        string tenantId, string? actorPrincipalId, SpendLimit limit, CancellationToken ct)
    {
        var isTenantScope = string.Equals(limit.SubjectType, SpendSubjectTypes.Tenant, StringComparison.OrdinalIgnoreCase);

        // A principal-scoped limit cannot be evaluated without a principal. Skipping is correct
        // rather than refusing: the tenant-scope limit still applies and is evaluated separately.
        if (!isTenantScope && string.IsNullOrEmpty(actorPrincipalId)) return null;

        var now = DateTime.UtcNow;

        // MaxConcurrentJobs — no reset time; it clears as jobs finish.
        if (limit.MaxConcurrentJobs is > 0)
        {
            var active = isTenantScope
                ? await _jobs.CountActiveByTenantAsync(tenantId)
                : await _jobs.CountActiveByActorAsync(tenantId, actorPrincipalId!);

            if (active >= limit.MaxConcurrentJobs)
            {
                return new CapBreach(
                    "MaxConcurrentJobs",
                    $"Concurrent job limit reached ({active}/{limit.MaxConcurrentJobs}). Wait for a running job to finish.",
                    null);
            }
        }

        // MaxJobsPerDay — a rolling 24h window, so it resets 24h after the oldest job in it.
        if (limit.MaxJobsPerDay is > 0)
        {
            var dayStart = now.AddDays(-1);
            var todayCount = isTenantScope
                ? await _jobs.CountByTenantSinceAsync(tenantId, dayStart)
                : await _jobs.CountByActorSinceAsync(tenantId, actorPrincipalId!, dayStart);

            if (todayCount >= limit.MaxJobsPerDay)
            {
                return new CapBreach(
                    "MaxJobsPerDay",
                    $"Daily job limit reached ({todayCount}/{limit.MaxJobsPerDay}).",
                    now.AddDays(1));
            }
        }

        // LimitUsd over the rolling period.
        if (limit.LimitUsd is > 0)
        {
            var periodDays = limit.PeriodDays > 0 ? limit.PeriodDays : 30;
            var windowStart = now.AddDays(-periodDays);

            var spent = isTenantScope
                ? await _jobs.SumCostByTenantAsync(tenantId, windowStart)
                : await _jobs.SumCostByActorAsync(tenantId, actorPrincipalId!, windowStart);

            var activeJobs = isTenantScope
                ? await _jobs.CountActiveByTenantAsync(tenantId)
                : await _jobs.CountActiveByActorAsync(tenantId, actorPrincipalId!);

            // The budget check subtracts in-flight commitment, not just recorded spend. CostUsd is
            // written at completion, so SUM(CostUsd) alone lets N concurrent jobs each pass and
            // collectively overshoot by N×. This self-reconciles as jobs complete, and because
            // MaxConcurrentJobs bounds activeJobs the worst-case overshoot is bounded and known.
            var committed = activeJobs * EstimatedJobCostUsd;
            var remaining = limit.LimitUsd.Value - spent - committed;

            if (remaining <= 0)
            {
                return new CapBreach(
                    "LimitUsd",
                    $"Spend limit reached: ${spent:F2} recorded plus ${committed:F2} in flight against a " +
                    $"${limit.LimitUsd.Value:F2} limit over {periodDays} days.",
                    windowStart.AddDays(periodDays));
            }
        }

        return null;
    }

    private async Task AuditBreachAsync(
        string tenantId, string? actorPrincipalId, SpendLimit limit, CapBreach breach)
    {
        await _audit.AppendAsync(new AuditEvent
        {
            TenantId = tenantId,
            ActorType = actorPrincipalId is null ? ActorTypes.System : ActorTypes.Agent,
            ActorId = actorPrincipalId,
            Action = AuditActions.CapBreach,
            SubjectType = AuditSubjectTypes.SpendLimit,
            SubjectId = limit.Id,
            BeforeJson = null,
            AfterJson = JsonSerializer.Serialize(new
            {
                breach.LimitName,
                breach.Message,
                breach.ResetAt,
                limit.SubjectType,
                limit.SubjectId,
            }),
            Origin = Origins.Api,
        });
    }

    /// <summary>
    /// Renders a breach as the 429 the spec requires, naming the limit hit and its reset time.
    /// </summary>
    public static IResult ToResult(CapBreach breach)
    {
        return Results.Json(new
        {
            error = breach.Message,
            limit = breach.LimitName,
            resetAt = breach.ResetAt,
        }, statusCode: StatusCodes.Status429TooManyRequests);
    }
}
