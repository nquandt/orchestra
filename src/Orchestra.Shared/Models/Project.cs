namespace Orchestra.Shared.Models;

public class Project
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string Name { get; set; } = string.Empty;
    public string RepoUrl { get; set; } = string.Empty;
    public string Branch { get; set; } = "main";
    public string DefaultModel { get; set; } = "gpt-5.4-nano";
    public string DefaultMode { get; set; } = "wait-for-human"; // or "auto-continue"
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    public ICollection<AgentTask> Tasks { get; set; } = [];
    public ICollection<Job> Jobs { get; set; } = [];
}
