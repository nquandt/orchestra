using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Identity.Web;
using Orchestra.Api.Identity;
using Orchestra.Data;

namespace Orchestra.Api.Setup;

/// <summary>
/// Authentication/authorization wiring extracted verbatim from Program.cs (ADR-13 part 2).
/// </summary>
public static class AuthSetupExtensions
{
    public static void AddOrchestraAuth(this WebApplicationBuilder builder)
    {
        builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
            .AddMicrosoftIdentityWebApi(builder.Configuration.GetSection("AzureAd"));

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
}
