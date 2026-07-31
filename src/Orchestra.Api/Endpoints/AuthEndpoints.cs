using System.Text.Json;
using Orchestra.Api.Identity;
using Orchestra.Domain.Models;

namespace Orchestra.Api.Endpoints;

/// <summary>
/// Auth config, health, and (Foundry-backed) models endpoints. Extracted verbatim
/// from Program.cs (ADR-13 part 2).
/// </summary>
public static class AuthEndpoints
{
    // Auth config + health are registered first (route registration order affects the
    // generated OpenAPI document's path ordering — kept split from MapModels to
    // reproduce the exact original Program.cs registration sequence; see ADR-13/14).
    public static void MapAuthAndHealth(IEndpointRouteBuilder app)
    {
        // --- Auth config (anonymous — consumed by the SPA and CLI to initialize MSAL) ---
        app.MapGet("/api/auth/config", (IConfiguration cfg) => new
        {
            tenantId = cfg["AzureAd:TenantId"],
            clientId = cfg["AzureAd:ClientId"],
            scopes = new[] { $"api://{cfg["AzureAd:ClientId"]}/user_impersonation" }
        }).AllowAnonymous();

        // --- Health ---
        app.MapGet("/api/health", () => new { service = "Orchestra.Api", status = "running" }).AllowAnonymous();

        // --- Current principal (identity, tenant, teams, roles, capabilities) ---
        app.MapGet("/api/me", GetCurrentPrincipal);
    }

    private static async Task<IResult> GetCurrentPrincipal(ICurrentPrincipal currentPrincipal, CancellationToken ct)
    {
        var info = await currentPrincipal.GetAsync(ct);
        if (info == null)
            return Results.Unauthorized();

        var response = new MeResponse(
            PrincipalId: info.Principal.Id,
            DisplayName: info.Principal.DisplayName,
            Email: info.User.Email,
            Tenant: new MeResponseTenant(
                Id: info.Tenant.Id,
                Name: info.Tenant.Name,
                Slug: info.Tenant.Slug,
                Mode: info.Tenant.Mode,
                Status: info.Tenant.Status),
            Teams: [],     // Empty in phase 1
            Roles: [],     // Empty in phase 1
            Capabilities: []); // Empty in phase 1

        return Results.Ok(response);
    }

    public static void MapModels(IEndpointRouteBuilder app)
    {
        // --- Models (dynamic from Foundry) ---
        app.MapGet("/api/models", async (IConfiguration cfg, ILogger<Program> logger) =>
        {
            var resourceId = cfg["Foundry:ResourceId"];
            var projectId = cfg["Foundry:ProjectId"];
            var apiKey = cfg["foundry-api-key"];

            if (string.IsNullOrEmpty(resourceId) || string.IsNullOrEmpty(apiKey))
                return Results.Ok(Array.Empty<object>());

            try
            {
                using var http = new HttpClient();
                http.DefaultRequestHeaders.Add("api-key", apiKey);
                var url = $"https://{resourceId}.services.ai.azure.com/api/projects/{projectId}/deployments?api-version=v1";
                var resp = await http.GetFromJsonAsync<JsonElement>(url);
                var deployments = resp.GetProperty("value").EnumerateArray()
                    .Select(d => new
                    {
                        id = d.GetProperty("name").GetString(),
                        name = d.TryGetProperty("modelName", out var mn) ? mn.GetString() : d.GetProperty("name").GetString(),
                        provider = d.TryGetProperty("modelPublisher", out var mp) ? mp.GetString() : "OpenAI",
                    })
                    .OrderBy(d => d.id == OrchestraDefaults.Model ? 0 : 1)
                    .ThenBy(d => d.id)
                    .ToArray();
                return Results.Ok(deployments);
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "Failed to fetch models from Foundry");
                return Results.Ok(Array.Empty<object>());
            }
        });
    }
}
