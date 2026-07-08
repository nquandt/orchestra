using Orchestra.Orchestration.Services;

namespace Orchestra.Api.Endpoints;

/// <summary>Credential endpoints extracted verbatim from Program.cs (ADR-13 part 2).</summary>
public static class CredentialEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        app.MapGet("/api/credentials", async (CredentialService creds) =>
            (await creds.ListCredentialsAsync()).Select(c => new { c.Name, c.Type }));

        app.MapPost("/api/credentials", () =>
            Results.BadRequest(new { error = "Credentials are managed via Azure Key Vault. Use: az keyvault secret set" }));
    }
}
