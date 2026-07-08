using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Identity.Web;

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

        // All routes require auth by default; individual endpoints opt out with .AllowAnonymous()
        builder.Services.AddAuthorizationBuilder()
            .SetFallbackPolicy(new AuthorizationPolicyBuilder()
                .RequireAuthenticatedUser()
                .Build());
    }
}
