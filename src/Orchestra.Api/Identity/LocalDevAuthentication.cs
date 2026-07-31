using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.Options;
using Orchestra.Domain.Models;

namespace Orchestra.Api.Identity;

/// <summary>
/// A local-only authentication scheme that takes the caller's identity from a request header.
///
/// <para><b>Why this exists.</b> Every human-facing access rule in phase 6 — private sessions, shares,
/// team membership, the 404/403 split — is only really proven by two different people driving a
/// running API. Entra tokens for two users cannot be minted offline, so without this seam those rules
/// are unit-tested and unverified, which is precisely the gap phase 5 warned about: unit tests confirm
/// the authorization logic while only a real request proves the wiring resolves at all.</para>
///
/// <para><b>Why it is not a hole.</b> It is registered only when the host environment is Development
/// <i>and</i> <c>Orchestra:LocalDev:AuthEnabled</c> is explicitly true — two independent conditions,
/// neither of which holds in any deployed environment (deployments run Production and never set the
/// flag). <see cref="ShouldEnable"/> is the single place that decision is made, and a conformance test
/// pins it. It grants no authority of its own: the header supplies an identity-provider subject, and
/// everything downstream — JIT provisioning, tenant resolution, team membership, every read predicate —
/// runs exactly as it does for a real Entra token. It cannot manufacture a permission; it can only
/// stand in for the login.</para>
/// </summary>
public sealed class LocalDevAuthenticationHandler : AuthenticationHandler<AuthenticationSchemeOptions>
{
    public const string SchemeName = "OrchestraLocalDev";

    /// <summary>The identity-provider subject to act as. Maps to the <c>sub</c> claim.</summary>
    public const string SubjectHeader = "X-Local-Dev-Subject";
    public const string EmailHeader = "X-Local-Dev-Email";
    public const string NameHeader = "X-Local-Dev-Name";

    public LocalDevAuthenticationHandler(
        IOptionsMonitor<AuthenticationSchemeOptions> options,
        ILoggerFactory logger,
        UrlEncoder encoder)
        : base(options, logger, encoder) { }

    /// <summary>
    /// Reads the environment and configuration, then defers the actual rule to
    /// <see cref="LocalDevAuthGate"/> — which lives in Orchestra.Domain so a conformance test can pin
    /// it without referencing this web application.
    /// </summary>
    public static bool ShouldEnable(IHostEnvironment environment, IConfiguration configuration) =>
        LocalDevAuthGate.ShouldEnable(
            environment.EnvironmentName,
            configuration.GetValue<bool>(LocalDevAuthGate.ConfigurationKey));

    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var subject = Request.Headers[SubjectHeader].ToString();
        if (string.IsNullOrWhiteSpace(subject))
            return Task.FromResult(AuthenticateResult.NoResult());

        var email = Request.Headers[EmailHeader].ToString();
        var name = Request.Headers[NameHeader].ToString();

        // Exactly the claim shape EntraTenantIdentityResolver reads, so the resolver runs unmodified
        // and the identity path under test is the real one rather than a parallel copy.
        var claims = new List<Claim> { new("sub", subject) };
        if (!string.IsNullOrWhiteSpace(email)) claims.Add(new Claim("preferred_username", email));
        claims.Add(new Claim("name", string.IsNullOrWhiteSpace(name) ? subject : name));

        var principal = new ClaimsPrincipal(new ClaimsIdentity(claims, SchemeName));
        return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(principal, SchemeName)));
    }
}
