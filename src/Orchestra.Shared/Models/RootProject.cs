namespace Orchestra.Shared.Models;

/// <summary>
/// Sentinel project for tasks that are not scoped to a repo-backed project yet.
/// </summary>
public static class RootProject
{
    public const string Id = "000000000000";
    public const string Name = "Unscoped";

    public static Project Create() => new()
    {
        Id = Id,
        Name = Name,
        RepoUrl = string.Empty,
        Branch = "main",
        DefaultModel = OrchestraDefaults.Model,
        DefaultMode = "wait-for-human",
    };

    public static string Resolve(string? projectId) =>
        string.IsNullOrWhiteSpace(projectId) ? Id : projectId;

    public static bool IsRoot(string? projectId) =>
        string.IsNullOrWhiteSpace(projectId) || projectId == Id;
}
