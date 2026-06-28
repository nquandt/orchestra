namespace Orchestra.Shared.Models;

public enum TaskStatus
{
    Pending,
    Ready,
    Assigned,
    WaitingHuman,
    InReview,
    Completed,
    Failed,
    Cancelled
}

public class AgentTask
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string ProjectId { get; set; } = RootProject.Id;
    public string? ParentId { get; set; }
    public string? AssignedJobId { get; set; }
    public string Title { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public TaskStatus Status { get; set; } = TaskStatus.Pending;
    public int Priority { get; set; } = 100;
    public string? RoleId { get; set; }
    public string Mode { get; set; } = "wait-for-human";
    public string? DependencyIds { get; set; }
    public string DependencyRule { get; set; } = "all";
    public string? ResultSummary { get; set; }
    public string? ResultArtifacts { get; set; }
    public string? SessionId { get; set; }
    public string? GitBranch { get; set; }
    public string CreatedBy { get; set; } = string.Empty;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? StartedAt { get; set; }
    public DateTime? CompletedAt { get; set; }
}
