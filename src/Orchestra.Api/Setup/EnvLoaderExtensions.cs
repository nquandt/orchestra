namespace Orchestra.Api.Setup;

/// <summary>
/// Loads the solution-root .env file (local dev only) into configuration/environment.
/// Extracted verbatim from Program.cs (ADR-13 part 2).
/// </summary>
public static class EnvLoaderExtensions
{
    public static void LoadDotEnv(this WebApplicationBuilder builder)
    {
        var envFile = Path.GetFullPath(Path.Combine(builder.Environment.ContentRootPath, "..", "..", ".env"));
        if (!File.Exists(envFile)) return;

        foreach (var line in File.ReadAllLines(envFile))
        {
            var trimmed = line.Trim();
            if (string.IsNullOrEmpty(trimmed) || trimmed.StartsWith('#')) continue;
            var eq = trimmed.IndexOf('=');
            if (eq <= 0) continue;
            var key = trimmed[..eq];
            var val = trimmed[(eq + 1)..];
            if (key.StartsWith("FOUNDRY_"))
            {
                var configKey = "Foundry:" + string.Join("", key[8..].Split('_').Select(s =>
                    char.ToUpper(s[0]) + s[1..].ToLower()));
                builder.Configuration[configKey] = val;
            }
            // AZURE_AD_TENANT_ID → AzureAd:TenantId, AZURE_AD_CLIENT_ID → AzureAd:ClientId
            if (key.StartsWith("AZURE_AD_"))
            {
                var configKey = "AzureAd:" + string.Join("", key[9..].Split('_').Select(s =>
                    char.ToUpper(s[0]) + s[1..].ToLower()));
                builder.Configuration[configKey] = val;
            }
            Environment.SetEnvironmentVariable(key, val);
        }
    }
}
