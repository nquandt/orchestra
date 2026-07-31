namespace Orchestra.Domain.Models;

/// <summary>
/// Registry entry for a clonable repository (spec/openspecs/projects-and-repos.md).
/// Defined once here; projects reference repos instead of carrying raw URLs.
/// </summary>
public class Repo : ITenantOwned
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    /// <summary>Owning tenant. Stamped from the <c>AccessScope</c> on write.</summary>
    public string? TenantId { get; set; }
    /// <summary>Owning team.</summary>
    public string? TeamId { get; set; }
    /// <summary>Unique slug, e.g. "order-service" — also the checkout dir name for multi-repo jobs.</summary>
    public string Name { get; set; } = string.Empty;
    public string Url { get; set; } = string.Empty;
    public string DefaultBranch { get; set; } = OrchestraDefaults.DefaultBranch;
    /// <summary>Explicit credential link; null = infer by host (legacy fallback).</summary>
    public string? CredentialName { get; set; }
    /// <summary>"github" | "ado" | "unknown" — derived from Url.</summary>
    public string Provider { get; set; } = "unknown";
    /// <summary>Shown to agents: what this repo is for.</summary>
    public string? Description { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    public static string InferProvider(string? url)
    {
        if (string.IsNullOrEmpty(url)) return "unknown";
        if (url.Contains("github.com", StringComparison.OrdinalIgnoreCase)) return "github";
        if (url.Contains("dev.azure.com", StringComparison.OrdinalIgnoreCase)
            || url.Contains("visualstudio.com", StringComparison.OrdinalIgnoreCase))
            return "ado";
        return "unknown";
    }

    /// <summary>Best-effort slug from a clone URL ("https://github.com/org/repo.git" → "repo").</summary>
    public static string SlugFromUrl(string url)
    {
        var trimmed = url.Trim().TrimEnd('/');
        var last = trimmed[(trimmed.LastIndexOf('/') + 1)..];
        if (last.EndsWith(".git", StringComparison.OrdinalIgnoreCase)) last = last[..^4];
        var slug = new string(last.Select(c => char.IsLetterOrDigit(c) ? char.ToLowerInvariant(c) : '-').ToArray()).Trim('-');
        return string.IsNullOrEmpty(slug) ? "repo" : slug;
    }
}
