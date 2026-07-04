namespace Orchestra.Shared.Models;

public static class OrchestraDefaults
{
    public const string Model = "gpt-5.4-nano";

    /// <summary>Wall-clock budget for the entire worker process (prompt, auto-continue, idle).</summary>
    public const int WorkerTimeoutMs = 3_600_000; // 60 min

    /// <summary>Active work budget per agent turn (rate-limit waits are excluded).</summary>
    public const int PromptTimeoutMs = 2_700_000; // 45 min

    /// <summary>Sentinel: resolve trunk branch from project metadata or the remote repo.</summary>
    public const string DefaultBranch = "__default__";
}
