using Orchestra.Api.Identity;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;

namespace Orchestra.Api.Endpoints;

/// <summary>Credential endpoints extracted verbatim from Program.cs (ADR-13 part 2).</summary>
public static class CredentialEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        app.MapGet("/api/credentials", async (CredentialService creds, IAgentJobContext agentContext) =>
        {
            // Names and types only — no secret material is returned here. Still gated: knowing which
            // credentials exist is reconnaissance, and credential.read is a declared capability.
            if (CapabilityGuard.Require(agentContext, Capabilities.CredentialRead) is { } capError) return capError;

            return Results.Ok((await creds.ListCredentialsAsync()).Select(c => new { c.Name, c.Type }));
        });

        app.MapPost("/api/credentials", () =>
            Results.BadRequest(new { error = "Credentials are managed via Azure Key Vault. Use: az keyvault secret set" }));
    }
}
