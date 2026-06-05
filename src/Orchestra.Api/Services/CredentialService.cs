using System.Text.Json;

namespace Orchestra.Api.Services;

public record GitCredential(string Name, string Type, string Pat);

/// <summary>
/// Manages git credentials.
/// 
/// In cloud: credentials are stored in Azure Key Vault as secrets named "git-cred--{slug}"
/// with JSON values: { "name": "My ADO", "type": "ado", "pat": "..." }
/// Key Vault is loaded into IConfiguration at startup, so all secrets are available as config keys.
/// 
/// Locally: credentials come from .env (ADO_PAT/GITHUB_PAT) or appsettings GitCredentials section.
/// </summary>
public class CredentialService
{
    private readonly IConfiguration _config;
    private readonly ILogger<CredentialService> _logger;

    public CredentialService(IConfiguration config, ILogger<CredentialService> logger)
    {
        _config = config;
        _logger = logger;
    }

    public Task<List<GitCredential>> ListCredentialsAsync(CancellationToken ct = default)
    {
        var creds = new List<GitCredential>();

        // Key Vault secrets loaded into IConfiguration:
        // Secret "git-cred--milwaukee-ado" becomes config key "git-cred:milwaukee-ado"
        // (Azure Key Vault config provider replaces -- with :)
        foreach (var kvp in _config.GetSection("git-cred").GetChildren())
        {
            if (!string.IsNullOrEmpty(kvp.Value))
            {
                var cred = ParseCredential(kvp.Value);
                if (cred != null) creds.Add(cred);
            }
        }

        // Also check structured config section: GitCredentials:[{name, type, pat}]
        var section = _config.GetSection("GitCredentials");
        if (section.Exists())
        {
            foreach (var child in section.GetChildren())
            {
                var name = child["Name"];
                var type = child["Type"];
                var pat = child["Pat"];
                if (!string.IsNullOrEmpty(name) && !string.IsNullOrEmpty(pat))
                    creds.Add(new GitCredential(name, type ?? "ado", pat));
            }
        }

        // Backward compat: flat env vars
        var adoPat = _config["Git:Ado:Pat"];
        if (!string.IsNullOrEmpty(adoPat) && !creds.Any(c => c.Type == "ado"))
            creds.Add(new GitCredential("Azure DevOps (default)", "ado", adoPat));

        var ghPat = _config["Git:GitHub:Pat"];
        if (!string.IsNullOrEmpty(ghPat) && !creds.Any(c => c.Type == "github"))
            creds.Add(new GitCredential("GitHub (default)", "github", ghPat));

        _logger.LogInformation("Found {Count} git credential(s)", creds.Count);
        return Task.FromResult(creds);
    }

    public async Task<GitCredential?> GetCredentialAsync(string name, CancellationToken ct = default)
    {
        var all = await ListCredentialsAsync(ct);
        return all.FirstOrDefault(c => c.Name.Equals(name, StringComparison.OrdinalIgnoreCase));
    }

    private static GitCredential? ParseCredential(string json)
    {
        try
        {
            var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            var name = root.GetProperty("name").GetString();
            var type = root.GetProperty("type").GetString();
            var pat = root.GetProperty("pat").GetString();
            if (name != null && pat != null)
                return new GitCredential(name, type ?? "ado", pat);
        }
        catch { }
        return null;
    }
}
