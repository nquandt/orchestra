using System.IdentityModel.Tokens.Jwt;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Identity.Web;
using Microsoft.IdentityModel.Tokens;
using Orchestra.Api.Identity;
using Orchestra.Data;
using Orchestra.Orchestration.Services;

namespace Orchestra.Api.Setup;

/// <summary>
/// Authentication/authorization wiring extracted verbatim from Program.cs (ADR-13 part 2),
/// extended in phase 4 with the job-bound agent token scheme.
/// </summary>
public static class AuthSetupExtensions
{
    /// <summary>Scheme name for Orchestra-issued job-bound agent tokens.</summary>
    public const string JobTokenScheme = "OrchestraJob";

    /// <summary>
    /// Scheme that inspects the incoming token and forwards to either Entra or the job-token
    /// scheme. Registered as the default so neither validator ever sees the other's tokens.
    /// </summary>
    public const string SelectorScheme = "OrchestraSelector";

    /// <param name="isDeployedEnvironment">
    /// True when running against real infrastructure (Key Vault is configured). A deployed
    /// environment without a job-token signing key cannot mint agent tokens at all, so it fails
    /// fast here rather than starting up and silently handing every sandbox no credential.
    /// </param>
    public static void AddOrchestraAuth(this WebApplicationBuilder builder, bool isDeployedEnvironment = false)
    {
        var jobTokenOptions = JobTokenOptions.FromConfiguration(builder.Configuration);

        if (!jobTokenOptions.IsConfigured && isDeployedEnvironment)
        {
            // Same fail-fast posture as the SQL connection string: a required secret being absent is
            // a deployment error, and the symptom otherwise ("agents can't call the API") is far
            // harder to diagnose than a refusal to start.
            throw new InvalidOperationException(
                "Job token signing key required. Agents authenticate with job-bound tokens signed by this key; " +
                "without it no sandbox receives an API credential. Create it with: " +
                "./deploy.sh --job-token-key  (or: az keyvault secret set --vault-name <vault> " +
                "--name job-token-signing-key --value \"$(openssl rand -base64 48)\"). " +
                "Rotating an existing key invalidates every unexpired agent token.");
        }

        if (!jobTokenOptions.IsConfigured)
        {
            // Local development: minting is skipped and sandboxes run without an API credential.
            // Set Orchestra:JobToken:SigningKey in .env to exercise the agent path locally.
            Console.WriteLine(
                "[orchestra] WARNING: Orchestra:JobToken:SigningKey is not configured — " +
                "job-bound agent tokens will not be minted and sandboxes will start without ORCA_TOKEN.");
        }

        builder.Services.AddSingleton(jobTokenOptions);

        var auth = builder.Services.AddAuthentication(SelectorScheme);
        auth.AddMicrosoftIdentityWebApi(builder.Configuration.GetSection("AzureAd"));

        // Whether the Entra validator can ever succeed. Microsoft.Identity.Web validates its options
        // lazily, on first use, and throws IDW10106 when ClientId is absent — so with no Entra
        // configuration, forwarding ANY request to it produces a 500 rather than a 401, including
        // anonymous ones like /health. That made a stack with no Azure account impossible to run:
        // the API started, reported unhealthy, and every request 500'd in the authentication
        // middleware before reaching a handler.
        //
        // An unconfigured validator cannot authenticate anyone, so declining to forward to it takes
        // no authority away — it only turns an unhandled exception into the refusal it should have
        // been.
        var entraConfigured = !string.IsNullOrWhiteSpace(builder.Configuration["AzureAd:ClientId"]);
        if (!entraConfigured)
        {
            Console.WriteLine(
                "[orchestra] WARNING: AzureAd:ClientId is not configured — Entra tokens cannot be " +
                "validated and will be refused with 401. Expected locally; a deployment error anywhere else.");
        }

        // Local-only header identity. Both conditions live in ShouldEnable so there is exactly one
        // place to audit, and neither holds in a deployed environment. See LocalDevAuthentication.cs
        // for why the seam exists at all.
        var localDevEnabled = LocalDevAuthenticationHandler.ShouldEnable(builder.Environment, builder.Configuration);
        if (localDevEnabled)
        {
            Console.WriteLine(
                "[orchestra] WARNING: local-dev header authentication is ENABLED. " +
                $"Any request carrying {LocalDevAuthenticationHandler.SubjectHeader} is authenticated as that subject. " +
                "This is Development-only and must never be reachable from a deployed environment.");

            auth.AddScheme<Microsoft.AspNetCore.Authentication.AuthenticationSchemeOptions, LocalDevAuthenticationHandler>(
                LocalDevAuthenticationHandler.SchemeName, _ => { });
        }

        // The job-token scheme validates Orchestra-issued tokens against the symmetric signing key.
        // It is registered even when unconfigured, so that a job token presented to a deployment
        // with no signing key fails validation rather than falling through to the Entra validator.
        auth.AddJwtBearer(JobTokenScheme, options =>
        {
            // Keep `sub` as `sub`. The default inbound mapping rewrites it to the long
            // ClaimTypes.NameIdentifier URI, which would make every lookup of the agent principal
            // silently return null.
            options.MapInboundClaims = false;

            options.TokenValidationParameters = new TokenValidationParameters
            {
                ValidateIssuer = true,
                ValidIssuer = JobTokenOptions.Issuer,
                ValidateAudience = true,
                ValidAudience = JobTokenOptions.Audience,
                ValidateLifetime = true,
                ValidateIssuerSigningKey = true,
                // No signing key configured means no job token can ever validate. Supplying a
                // random key here would be worse than failing: it would look configured.
                IssuerSigningKey = jobTokenOptions.IsConfigured ? jobTokenOptions.BuildKey() : null,
                // HMAC only. Without pinning this, a token could nominate "none" or an asymmetric
                // algorithm and sidestep the key entirely.
                ValidAlgorithms = [SecurityAlgorithms.HmacSha256],
                ClockSkew = TimeSpan.FromSeconds(30),
            };

            // SSE endpoints cannot send headers; the worker passes its token the same way.
            options.Events = new JwtBearerEvents
            {
                OnMessageReceived = ctx =>
                {
                    if (string.IsNullOrEmpty(ctx.Token) &&
                        ctx.Request.Query.TryGetValue("access_token", out var queryToken))
                        ctx.Token = queryToken;
                    return Task.CompletedTask;
                },
            };
        });

        // Forwards each request to the right validator based on the token's issuer. Entra tokens and
        // job tokens are different trust domains; letting either validator see the other's tokens is
        // how a confusion bug gets written later.
        auth.AddPolicyScheme(SelectorScheme, SelectorScheme, options =>
        {
            options.ForwardDefaultSelector = context =>
            {
                var token = ExtractToken(context);

                // A real bearer token always wins, so enabling this locally cannot shadow or downgrade
                // a token-authenticated request — the header is only consulted when there is no token.
                if (string.IsNullOrEmpty(token)
                    && localDevEnabled
                    && !string.IsNullOrEmpty(context.Request.Headers[LocalDevAuthenticationHandler.SubjectHeader]))
                    return LocalDevAuthenticationHandler.SchemeName;

                if (string.IsNullOrEmpty(token)) return EntraOr(JobTokenScheme);

                return IsOrchestraIssuedToken(token)
                    ? JobTokenScheme
                    : EntraOr(JobTokenScheme);

                // Route to Entra only when it could possibly validate. When it cannot, fall through
                // to the job-token scheme, which refuses cleanly with 401 — a token it did not mint
                // never validates against its signing key. The alternative is IDW10106 as a 500.
                string EntraOr(string fallback) =>
                    entraConfigured ? JwtBearerDefaults.AuthenticationScheme : fallback;
            };
        });

        // Accept both api://<clientId> and <clientId> as valid audiences
        // (v1 tokens use the clientId directly, v2 tokens use api://<clientId>)
        builder.Services.PostConfigure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, options =>
        {
            var clientId = builder.Configuration["AzureAd:ClientId"] ?? "";
            options.TokenValidationParameters.ValidAudiences = new[]
            {
                clientId,
                $"api://{clientId}",
            };
            options.TokenValidationParameters.LogValidationExceptions = true;
        });

        // Allow SSE endpoints to pass the token as ?access_token= query parameter
        builder.Services.PostConfigure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme + "_SSE", _ => { });
        builder.Services.PostConfigure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, options =>
        {
            var existing = options.Events?.OnMessageReceived;
            options.Events ??= new JwtBearerEvents();
            options.Events.OnMessageReceived = async ctx =>
            {
                if (existing != null) await existing(ctx);
                if (string.IsNullOrEmpty(ctx.Token) &&
                    ctx.Request.Query.TryGetValue("access_token", out var queryToken))
                    ctx.Token = queryToken;
            };
        });

        // Dedicated-mode tenant validation for JOB tokens. The Entra check below does not cover
        // these — they are validated by a different scheme and carry their tenant as a signed
        // `tenant_id` claim rather than an identity-provider claim. Without this, a job token would
        // be the one credential that walks past the pin, which is invariant I-2's failure mode.
        builder.Services.PostConfigure<JwtBearerOptions>(JobTokenScheme, options =>
        {
            var existing = options.Events?.OnTokenValidated;
            options.Events ??= new JwtBearerEvents();
            options.Events.OnTokenValidated = async ctx =>
            {
                if (existing != null) await existing(ctx);

                var loggerFactory = ctx.HttpContext.RequestServices.GetRequiredService<ILoggerFactory>();
                var logger = loggerFactory.CreateLogger(typeof(AuthSetupExtensions).FullName!);

                var tokenKind = ctx.Principal?.FindFirst(JobTokenClaims.TokenKind)?.Value;
                if (tokenKind != JobTokenClaims.AgentTokenKind)
                {
                    // Validated by the job scheme but not marked as a job token: refuse rather than
                    // guess. Only tokens this system minted carry the marker.
                    logger.LogWarning("Job-token rejection: token_kind claim absent or unexpected");
                    ctx.Fail("Not an Orchestra job token");
                    return;
                }

                var tenantClaim = ctx.Principal?.FindFirst(JobTokenClaims.TenantId)?.Value;
                if (string.IsNullOrEmpty(tenantClaim))
                {
                    logger.LogWarning("Job-token rejection: no tenant_id claim");
                    ctx.Fail("Job token carries no tenant");
                    return;
                }

                if (string.IsNullOrEmpty(ctx.Principal?.FindFirst(JobTokenClaims.JobId)?.Value))
                {
                    // A job token that is not bound to a job is the exact hole this design closes.
                    logger.LogWarning("Job-token rejection: no job_id claim");
                    ctx.Fail("Job token carries no job binding");
                    return;
                }

                var tenancyOptions = ctx.HttpContext.RequestServices.GetRequiredService<TenancyOptions>();
                if (tenancyOptions.IsDedicated && tenantClaim != tenancyOptions.TenantId)
                {
                    logger.LogWarning(
                        "Dedicated-mode rejection at authentication: job token carries tenant {ResolvedTenant} but deployment is pinned to {PinnedTenant}",
                        tenantClaim, tenancyOptions.TenantId);
                    ctx.Fail("Token does not resolve to the pinned tenant");
                }
            };
        });

        // Dedicated-mode tenant validation: in dedicated mode, reject tokens that resolve to
        // any tenant other than the pinned one (spec requirement 3, acceptance criterion).
        // This happens at authentication time, before any handler runs (spec requirement).
        builder.Services.PostConfigure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, options =>
        {
            var existing = options.Events?.OnTokenValidated;
            options.Events ??= new JwtBearerEvents();
            options.Events.OnTokenValidated = async ctx =>
            {
                if (existing != null) await existing(ctx);

                var tenancyOptions = ctx.HttpContext.RequestServices.GetRequiredService<TenancyOptions>();
                if (!tenancyOptions.IsDedicated)
                    return; // Only apply dedicated-mode check in dedicated mode

                var loggerFactory = ctx.HttpContext.RequestServices.GetRequiredService<ILoggerFactory>();
                var logger = loggerFactory.CreateLogger(typeof(AuthSetupExtensions).FullName!);

                var resolver = ctx.HttpContext.RequestServices.GetRequiredService<ITenantIdentityResolver>();
                var resolved = ctx.Principal is null
                    ? null
                    : await resolver.ResolveAsync(ctx.Principal, CancellationToken.None);

                // A dedicated deployment is pinned to one enterprise IdP tenant, so the provider's
                // tenant claim is mandatory here. Absent claim == cannot prove which tenant this
                // token belongs to == reject. Letting it through would fall through to the
                // default-tenant path and silently admit the token into the pinned tenant.
                if (resolved?.IdpTenantId == null)
                {
                    logger.LogWarning(
                        "Dedicated-mode rejection at authentication: token carries no identity-provider tenant claim");
                    ctx.Fail("Token does not resolve to the pinned tenant");
                    return;
                }

                var tenantRepository = ctx.HttpContext.RequestServices.GetRequiredService<TenantRepository>();
                var tenant = await tenantRepository.GetByIdpTenantIdAsync(resolved.IdpTenantId);
                if (tenant?.Id != tenancyOptions.TenantId)
                {
                    logger.LogWarning(
                        "Dedicated-mode rejection at authentication: token resolved to tenant {ResolvedTenant} but deployment is pinned to {PinnedTenant}",
                        tenant?.Id ?? "(not found)", tenancyOptions.TenantId);
                    ctx.Fail("Token does not resolve to the pinned tenant");
                }
            };
        });

        // All routes require auth by default; individual endpoints opt out with .AllowAnonymous()
        builder.Services.AddAuthorizationBuilder()
            .SetFallbackPolicy(new AuthorizationPolicyBuilder()
                .RequireAuthenticatedUser()
                .Build());
    }

    /// <summary>Reads the bearer token from the Authorization header, or the SSE query fallback.</summary>
    private static string? ExtractToken(HttpContext context)
    {
        var header = context.Request.Headers.Authorization.ToString();
        if (!string.IsNullOrEmpty(header) && header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            return header["Bearer ".Length..].Trim();

        return context.Request.Query.TryGetValue("access_token", out var queryToken)
            ? queryToken.ToString()
            : null;
    }

    /// <summary>
    /// Peeks at the token's issuer to pick a validator.
    ///
    /// This reads the token WITHOUT validating it, which is safe only because the answer is used
    /// solely to choose which validator runs — the chosen scheme then verifies the signature,
    /// issuer, audience, and lifetime from scratch. A forged <c>iss</c> can therefore only route a
    /// token to a validator that will reject it. It must never be used for an authorization
    /// decision.
    /// </summary>
    private static bool IsOrchestraIssuedToken(string token)
    {
        try
        {
            var handler = new JwtSecurityTokenHandler();
            if (!handler.CanReadToken(token)) return false;
            var parsed = handler.ReadJwtToken(token);
            return string.Equals(parsed.Issuer, JobTokenOptions.Issuer, StringComparison.Ordinal);
        }
        catch
        {
            // Unparseable: send it to the Entra validator, which will reject it. Never treat a
            // malformed token as an Orchestra-issued one.
            return false;
        }
    }
}
