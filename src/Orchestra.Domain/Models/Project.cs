namespace Orchestra.Domain.Models;

public class Project : ITenantOwned
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    /// <summary>Owning tenant. Stamped from the <c>AccessScope</c> on write.</summary>
    public string? TenantId { get; set; }
    /// <summary>Owning team — the unit projects are shared through.</summary>
    public string? TeamId { get; set; }
    public string Name { get; set; } = string.Empty;
    public string RepoUrl { get; set; } = string.Empty;
    public string Branch { get; set; } = "main";
    public string DefaultModel { get; set; } = OrchestraDefaults.Model;
    public string DefaultMode { get; set; } = "wait-for-human";

    /// <summary><see cref="Visibilities.Team"/> or <see cref="Visibilities.Private"/>.</summary>
    public string Visibility { get; set; } = Visibilities.Team;

    /// <summary>Who created it — a private project is readable by its creator regardless of team.</summary>
    public string? CreatedByPrincipalId { get; set; }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
