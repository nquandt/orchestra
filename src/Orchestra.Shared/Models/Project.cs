namespace Orchestra.Shared.Models;

public class Project
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string Name { get; set; } = string.Empty;
    public string RepoUrl { get; set; } = string.Empty;
    public string Branch { get; set; } = "main";
    public string DefaultModel { get; set; } = OrchestraDefaults.Model;
    public string DefaultMode { get; set; } = "wait-for-human";
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
