using System.Text;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;
using Xunit;

namespace Orchestra.Shared.Tests;

/// <summary>
/// Job-bound agent tokens. These replace the shared Orchestra.Worker app-role credential, whose
/// defining problem was that the job id was asserted by the sandbox rather than signed by the API.
/// </summary>
public class JobTokenTests
{
    private const string TestKey = "test-signing-key-that-is-long-enough-for-hmac-sha256";

    private static JobTokenService Service(int ttlMinutes = 60) =>
        new(new JobTokenOptions { SigningKey = TestKey, TtlMinutes = ttlMinutes },
            NullLogger<JobTokenService>.Instance);

    private static TokenValidationParameters ValidationParameters(string key = TestKey) => new()
    {
        ValidateIssuer = true,
        ValidIssuer = JobTokenOptions.Issuer,
        ValidateAudience = true,
        ValidAudience = JobTokenOptions.Audience,
        ValidateLifetime = true,
        ValidateIssuerSigningKey = true,
        IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(key)),
        ValidAlgorithms = [SecurityAlgorithms.HmacSha256],
        ClockSkew = TimeSpan.FromSeconds(30),
    };

    private static async Task<TokenValidationResult> ValidateAsync(string token, string key = TestKey) =>
        await new JsonWebTokenHandler().ValidateTokenAsync(token, ValidationParameters(key));

    [Fact]
    public async Task A_minted_token_carries_the_signed_job_tenant_and_capabilities()
    {
        var minted = Service().Mint("tenant01", "job_a", "agent01", [Capabilities.PrOpen, Capabilities.TaskCreate]);

        var result = await ValidateAsync(minted.Token);
        Assert.True(result.IsValid);

        var claims = result.ClaimsIdentity.Claims.ToList();
        Assert.Equal("tenant01", claims.First(c => c.Type == JobTokenClaims.TenantId).Value);
        Assert.Equal("job_a", claims.First(c => c.Type == JobTokenClaims.JobId).Value);
        Assert.Equal("agent01", claims.First(c => c.Type == JobTokenClaims.Subject).Value);
        Assert.Equal(JobTokenClaims.AgentTokenKind, claims.First(c => c.Type == JobTokenClaims.TokenKind).Value);

        var caps = claims.Where(c => c.Type == JobTokenClaims.Capability).Select(c => c.Value).ToHashSet();
        Assert.Equal([Capabilities.PrOpen, Capabilities.TaskCreate], caps.OrderBy(c => c).ToHashSet());
    }

    [Fact]
    public async Task A_token_signed_with_a_different_key_does_not_validate()
    {
        var minted = Service().Mint("tenant01", "job_a", "agent01", [Capabilities.PrOpen]);

        var result = await ValidateAsync(minted.Token, "a-completely-different-key-also-long-enough-32");
        Assert.False(result.IsValid);
    }

    [Fact]
    public async Task An_expired_token_does_not_validate()
    {
        // Negative TTL puts expiry in the past, beyond the 30s clock skew allowance.
        var minted = Service(ttlMinutes: -5).Mint("tenant01", "job_a", "agent01", [Capabilities.PrOpen]);

        var result = await ValidateAsync(minted.Token);
        Assert.False(result.IsValid);
    }

    [Fact]
    public void Ttl_defaults_to_one_hour()
    {
        // The short lifetime is the revocation mechanism, so the default matters.
        var minted = Service().Mint("tenant01", "job_a", "agent01", []);
        var ttl = minted.ExpiresAt - DateTime.UtcNow;

        Assert.InRange(ttl.TotalMinutes, 59, 61);
    }

    [Fact]
    public void A_token_with_no_capabilities_mints_cleanly()
    {
        // Default deny is a normal state, not an error: a disabled identity resolves to no
        // capabilities and must still get a token that authenticates and does nothing.
        var minted = Service().Mint("tenant01", "job_a", "agent01", []);
        Assert.False(string.IsNullOrEmpty(minted.Token));
    }

    [Fact]
    public void Duplicate_capabilities_are_emitted_once()
    {
        var minted = Service().Mint("tenant01", "job_a", "agent01",
            [Capabilities.PrOpen, "PR.OPEN", Capabilities.PrOpen]);

        var parsed = new JsonWebTokenHandler().ReadJsonWebToken(minted.Token);
        Assert.Single(parsed.Claims, c => c.Type == JobTokenClaims.Capability);
    }

    [Fact]
    public void A_short_signing_key_is_refused_rather_than_padded()
    {
        var options = new JobTokenOptions { SigningKey = "too-short" };
        var ex = Assert.Throws<InvalidOperationException>(() => options.BuildKey());
        Assert.Contains("at least 32 bytes", ex.Message);
    }

    [Fact]
    public void An_unconfigured_service_reports_itself_unconfigured()
    {
        var options = new JobTokenOptions { SigningKey = null };
        Assert.False(options.IsConfigured);
        Assert.Throws<InvalidOperationException>(() => options.BuildKey());
    }

    [Fact]
    public void Configuration_binds_the_signing_key_and_ttl()
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Orchestra:JobToken:SigningKey"] = TestKey,
            ["Orchestra:JobToken:TtlMinutes"] = "30",
        }).Build();

        var options = JobTokenOptions.FromConfiguration(config);

        Assert.True(options.IsConfigured);
        Assert.Equal(30, options.TtlMinutes);
    }

    [Fact]
    public void The_key_vault_secret_name_is_accepted_as_well_as_the_config_path()
    {
        // Key Vault flattens `--` to `:`; both spellings must work or the deployed API would
        // silently fall back to minting no tokens at all.
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["job-token-signing-key"] = TestKey,
        }).Build();

        Assert.True(JobTokenOptions.FromConfiguration(config).IsConfigured);
    }

    [Fact]
    public async Task Tokens_for_different_jobs_are_distinguishable_by_their_signed_claim()
    {
        var service = Service();
        var tokenA = service.Mint("tenant01", "job_a", "agent01", [Capabilities.PrOpen]);
        var tokenB = service.Mint("tenant01", "job_b", "agent01", [Capabilities.PrOpen]);

        var a = await ValidateAsync(tokenA.Token);
        var b = await ValidateAsync(tokenB.Token);

        var jobA = a.ClaimsIdentity.Claims.First(c => c.Type == JobTokenClaims.JobId).Value;
        var jobB = b.ClaimsIdentity.Claims.First(c => c.Type == JobTokenClaims.JobId).Value;

        Assert.Equal("job_a", jobA);
        Assert.Equal("job_b", jobB);

        // And the binding check refuses the cross-use that the old shared credential permitted.
        var identityA = new AgentJobIdentity("tenant01", jobA, "agent01", new HashSet<string>());
        Assert.Equal(AccessDecision.WrongJob, AgentAuthorization.RequireJobBinding(identityA, "job_b"));
    }
}
