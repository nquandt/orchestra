namespace Orchestra.Shared.Models;

public enum TaskStatus
{
    Pending,
    Ready,
    Assigned,
    WaitingHuman,
    Completed,
    Failed,
    Cancelled
}

public class AgentTask
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string ProjectId { get; set; } = string.Empty;
    public string? ParentId { get; set; }
    public string Title { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public TaskStatus Status { get; set; } = TaskStatus.Pending;
    public int Priority { get; set; } = 100;

    // Execution
    public string? AssignedJobId { get; set; }
    public string? RoleId { get; set; }
    public string Mode { get; set; } = "wait-for-human";

    // Dependencies (stored as comma-separated task IDs for simplicity)
    public string? DependencyIds { get; set; }
    public string DependencyRule { get; set; } = "all";

    // Result
    public string? ResultSummary { get; set; }
    public string? ResultArtifacts { get; set; } // JSON array of paths/URLs
    public string? SessionId { get; set; }

    // Git
    public string? GitBranch { get; set; }

    // Lifecycle
    public string CreatedBy { get; set; } = string.Empty; // userId or "agent:<jobId>"
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? StartedAt { get; set; }
    public DateTime? CompletedAt { get; set; }

    // Navigation
    public Project? Project { get; set; }
    public Job? AssignedJob { get; set; }
    public AgentTask? Parent { get; set; }
    public ICollection<AgentTask> Children { get; set; } = [];
}
