namespace Orchestra.Domain.Models;

/// <summary>Constants for actor types and origins, used by the structured provenance columns on Jobs and Tasks.</summary>
public static class ActorTypes
{
    public const string User = "user";
    public const string Agent = "agent";
    public const string System = "system";
}

public static class Origins
{
    public const string Dashboard = "dashboard";
    public const string Cli = "cli";
    public const string Api = "api";
    public const string Processor = "processor";
    public const string Agent = "agent";
}

/// <summary>Reserved ActorId values for system-triggered work.</summary>
public static class SystemActors
{
    public const string ReviewLoop = "review-loop";
    public const string FailureLoop = "failure-loop";
    public const string JobContinuation = "job-continuation";
    /// <summary>Declarative agent-identity reconciliation, when no human principal drove the sync.</summary>
    public const string Reconciler = "agent-reconciler";
}
