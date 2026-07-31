using System.Security.Claims;
using System.Text;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Configuration for job-bound agent tokens (spec/openspecs/access-control.md — "Agent tokens").
/// </summary>
public class JobTokenOptions
{
    public const string Issuer = "orchestra";
    public const string Audience = "orchestra-job";

    /// <summary>
    /// Symmetric signing key. Both minting and validation happen inside the API, so a symmetric key
    /// is sufficient and avoids standing up key distribution; it is supplied from Key Vault in
    /// deployed environments via the existing configuration-secrets wiring.
    /// </summary>
    public string? SigningKey { get; set; }

    /// <summary>
    /// 1 hour, per spec. The short lifetime IS the revocation mechanism: renewal re-resolves
    /// capabilities from the current identity, so revoking a capability or disabling an identity
    /// takes effect within one TTL on every running job without a revocation list.
    /// </summary>
    public int TtlMinutes { get; set; } = 60;

    public bool IsConfigured => !string.IsNullOrWhiteSpace(SigningKey);

    public static JobTokenOptions FromConfiguration(IConfiguration config)
    {
        var options = new JobTokenOptions
        {
            // Key Vault flattens `--` to `:`; both spellings are accepted so the secret can be named
            // either way without a silent fallback to unsigned operation.
            SigningKey = config["Orchestra:JobToken:SigningKey"]
                ?? config["job-token-signing-key"],
        };

        if (int.TryParse(config["Orchestra:JobToken:TtlMinutes"], out var ttl) && ttl > 0)
            options.TtlMinutes = ttl;

        return options;
    }

    /// <summary>
    /// HMAC-SHA256 needs at least 256 bits of key. A shorter key is a configuration error, not
    /// something to pad silently — padding would produce tokens that validate but carry far less
    /// entropy than the algorithm advertises.
    /// </summary>
    public SymmetricSecurityKey BuildKey()
    {
        if (!IsConfigured)
            throw new InvalidOperationException("Orchestra:JobToken:SigningKey is not configured.");

        var bytes = Encoding.UTF8.GetBytes(SigningKey!);
        if (bytes.Length < 32)
            throw new InvalidOperationException(
                $"Orchestra:JobToken:SigningKey must be at least 32 bytes for HMAC-SHA256; got {bytes.Length}.");

        return new SymmetricSecurityKey(bytes);
    }
}

/// <summary>Claim names carried by a job-bound token.</summary>
public static class JobTokenClaims
{
    /// <summary>The agent identity's principal id.</summary>
    public const string Subject = "sub";
    public const string TenantId = "tenant_id";
    /// <summary>The job this token is bound to. Signed, not asserted — this is the whole point.</summary>
    public const string JobId = "job_id";
    /// <summary>One claim per capability in the resolved effective set.</summary>
    public const string Capability = "caps";
    /// <summary>Marks the token as an agent job token, so a human token can never be mistaken for one.</summary>
    public const string TokenKind = "token_kind";
    public const string AgentTokenKind = "agent-job";
}

/// <summary>
/// Mints job-bound agent tokens.
///
/// The shared <c>Orchestra.Worker</c> app-role token this replaces had no user claim, was identical
/// for every job, carried the full API surface, and was not bound to the job it was issued for — a
/// sandbox could assert any <c>ORCA_JOB_ID</c> it liked. Here the job id is signed.
///
/// The persistent identity supplies governance and audit continuity; the per-job token supplies
/// binding and blast radius.
/// </summary>
public class JobTokenService
{
    private readonly JobTokenOptions _options;
    private readonly ILogger<JobTokenService> _logger;

    public JobTokenService(JobTokenOptions options, ILogger<JobTokenService> logger)
    {
        _options = options;
        _logger = logger;
    }

    public bool IsConfigured => _options.IsConfigured;

    public int TtlMinutes => _options.TtlMinutes;

    /// <summary>
    /// Mints a token pinning tenant, job, and the resolved effective capability set.
    /// </summary>
    /// <param name="tenantId">Tenant the job belongs to.</param>
    /// <param name="jobId">Job the token is bound to.</param>
    /// <param name="agentPrincipalId">Subject: the agent identity's principal.</param>
    /// <param name="capabilities">
    /// The effective set — identity capabilities ∩ the task role's allowedActions — already resolved
    /// by the caller. This method does not compute it, so that the intersection has exactly one
    /// authority (see <c>JobCapabilityResolver</c>).
    /// </param>
    public MintedJobToken Mint(
        string tenantId,
        string jobId,
        string agentPrincipalId,
        IEnumerable<string> capabilities)
    {
        var key = _options.BuildKey();
        var now = DateTime.UtcNow;
        var expires = now.AddMinutes(_options.TtlMinutes);

        var claims = new List<Claim>
        {
            new(JobTokenClaims.Subject, agentPrincipalId),
            new(JobTokenClaims.TenantId, tenantId),
            new(JobTokenClaims.JobId, jobId),
            new(JobTokenClaims.TokenKind, JobTokenClaims.AgentTokenKind),
        };

        // Emitted as repeated claims rather than one space-delimited string: capability names are
        // matched exactly, and a delimiter invites a name containing the delimiter to smuggle a
        // second capability past the check.
        foreach (var capability in capabilities.Distinct(StringComparer.OrdinalIgnoreCase))
            claims.Add(new Claim(JobTokenClaims.Capability, capability));

        var descriptor = new SecurityTokenDescriptor
        {
            Issuer = JobTokenOptions.Issuer,
            Audience = JobTokenOptions.Audience,
            Subject = new ClaimsIdentity(claims),
            NotBefore = now,
            Expires = expires,
            IssuedAt = now,
            SigningCredentials = new SigningCredentials(key, SecurityAlgorithms.HmacSha256),
        };

        var token = new JsonWebTokenHandler().CreateToken(descriptor);

        _logger.LogInformation(
            "Minted job token for job {JobId} (tenant {TenantId}, agent {AgentPrincipalId}) with {CapabilityCount} capabilities, expiring {Expires:o}",
            jobId, tenantId, agentPrincipalId, claims.Count(c => c.Type == JobTokenClaims.Capability), expires);

        return new MintedJobToken(token, expires);
    }
}

/// <param name="Token">The signed JWT.</param>
/// <param name="ExpiresAt">Absolute expiry, so the worker can schedule renewal without decoding the token.</param>
public record MintedJobToken(string Token, DateTime ExpiresAt);
