using System.Text.Json;
using Orchestra.Api.Identity;
using Orchestra.Data;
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
        app.MapGet("/api/auth/config", (IConfiguration cfg, IHostEnvironment env) => new
        {
            tenantId = cfg["AzureAd:TenantId"],
            clientId = cfg["AzureAd:ClientId"],
            scopes = new[] { $"api://{cfg["AzureAd:ClientId"]}/user_impersonation" },
            // Tells the SPA which credential path to use. Without it the portal has no way to know
            // that MSAL cannot work here, and on a machine with no Entra tenant it fails at bootstrap
            // with an empty clientId — the portal was unreachable on the local stack for this reason.
            //
            // Safe to report: it reveals only that a seam is enabled which is already gated on
            // Development AND an explicit flag, and anyone can discover it by sending the header.
            // It grants nothing — LocalDevAuthGate is still the only thing that decides.
            localDevAuth = LocalDevAuthenticationHandler.ShouldEnable(env, cfg),
        }).AllowAnonymous();

        // --- Health ---
        app.MapGet("/api/health", () => new { service = "Orchestra.Api", status = "running" }).AllowAnonymous();

        // --- Current principal (identity, tenant, teams, roles, capabilities) ---
        // Typed so the shape reaches api-types.ts: phase 1 left it untyped, which meant the DTO could
        // change without the generated contract noticing — exactly the failure ADR-14 exists to prevent.
        app.MapGet("/api/me", GetCurrentPrincipal)
            .Produces<MeResponse>()
            .Produces(StatusCodes.Status401Unauthorized);
    }

    private static async Task<IResult> GetCurrentPrincipal(
        ICurrentPrincipal currentPrincipal,
        PrincipalRepository principals,
        TeamRepository teams,
        CancellationToken ct)
    {
        var info = await currentPrincipal.GetAsync(ct);
        if (info == null)
            return Results.Unauthorized();

        // Phase 6: real membership, resolved through the same lookup that builds the request scope, so
        // what /api/me reports and what the read predicates enforce cannot drift apart.
        var memberships = await principals.ListTeamMembershipsAsync(info.Tenant.Id, info.Principal.Id);
        var scope = AccessScope.ForPrincipal(
            info.Tenant.Id, info.Principal.Id, memberships.Select(m => m.TeamId).ToArray());

        var teamRows = (await teams.ListAsync(scope)).ToDictionary(t => t.Id);
        var teamDtos = memberships
            .Select(m => new MeResponseTeam(
                m.TeamId,
                teamRows.TryGetValue(m.TeamId, out var t) ? t.Name : m.TeamId,
                teamRows.TryGetValue(m.TeamId, out var t2) ? t2.Slug : "",
                m.Role))
            .ToArray();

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
            Teams: teamDtos,
            Roles: teamDtos.Select(t => t.Role).Distinct().ToArray(),
            // Capabilities are a property of an agent identity's minted job token, not of a human
            // principal — a person's authority is expressed through team roles and grants. This stays
            // empty for humans by design rather than by omission.
            Capabilities: []);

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

        // --- Harnesses (static, from config) ---
        //
        // Served rather than hardcoded in the UI so a picker reflects what this deployment
        // actually supports. Not validated against: the API does not choose the worker image, so
        // this is what the deployment *advertises*, and the worker is what fails an id it cannot run.
        //
        // Kept in step with Orchestra.Harness/src/harness-registry.ts by
        // HarnessRegistryConformanceTests — two lists in two languages drift silently otherwise,
        // and the drift shows up as a picker offering an agent the worker cannot start.
        app.MapGet("/api/harnesses", (IConfiguration cfg) =>
        {
            var enabled = cfg.GetSection("Orchestra:Harnesses:Enabled").Get<string[]>();
            var all = HarnessCatalog.All;
            var visible = enabled is { Length: > 0 }
                ? all.Where(h => enabled.Contains(h.Id, StringComparer.OrdinalIgnoreCase)).ToArray()
                : all;
            // Read from the same setting the worker resolves a NULL Jobs.Harness against, so an
            // operator who pins the default back sees the picker agree. Advertising one default
            // while the sandbox runs another is the drift this endpoint exists to prevent.
            var defaultId = cfg["Orchestra:DefaultHarness"] is { Length: > 0 } pinned
                ? pinned.Trim()
                : HarnessCatalog.DefaultId;
            return Results.Ok(visible.Select(h =>
                new HarnessResponse(h.Id, h.Name, h.Description,
                    string.Equals(h.Id, defaultId, StringComparison.OrdinalIgnoreCase))));
        })
            .Produces<IEnumerable<HarnessResponse>>();
    }
}
