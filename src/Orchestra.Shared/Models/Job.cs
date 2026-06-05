namespace Orchestra.Shared.Models;

public enum JobStatus
{
    Queued,
    Provisioning,
    Running,
    Paused,
    Completed,
    Failed,
    Cancelled
}

public class Job
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string? ProjectId { get; set; }
    public string? TaskId { get; set; }

    // What to do
    public string RepoUrl { get; set; } = string.Empty;
    public string Branch { get; set; } = "main";
    public string Prompt { get; set; } = string.Empty;
    public string Model { get; set; } = "gpt-5.4-nano";

    // Execution state
    public JobStatus Status { get; set; } = JobStatus.Queued;
    public string? ContainerId { get; set; } // Docker container ID or ACA sandbox ID
    public string? ContainerHost { get; set; } // WebSocket URL for RPC bridge
    public int ContainerPort { get; set; } = 8765;

    // Lifecycle
    public string? CreatedBy { get; set; }
    public string? CredentialName { get; set; } // git credential to use
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? StartedAt { get; set; }
    public DateTime? CompletedAt { get; set; }

    // Result
    public string? ResultSummary { get; set; }
    public string? ErrorMessage { get; set; }

    // Navigation
    public Project? Project { get; set; }
    public AgentTask? Task { get; set; }
}
