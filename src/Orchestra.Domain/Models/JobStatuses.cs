namespace Orchestra.Domain.Models;

/// <summary>Job status values stored as PascalCase strings in SQL (never enum ordinals).</summary>
public static class JobStatuses
{
    public const string Queued = "Queued";
    public const string Provisioning = "Provisioning";
    public const string Running = "Running";
    public const string Paused = "Paused";
    public const string WaitingHuman = "WaitingHuman";
    public const string Completed = "Completed";
    public const string Failed = "Failed";
    public const string Cancelled = "Cancelled";

    public static readonly string[] Active =
    [
        Queued, Provisioning, Running, Paused, WaitingHuman,
    ];

    public static readonly string[] Terminal =
    [
        Completed, Failed, Cancelled,
    ];

    private static readonly Dictionary<string, string> LegacyNumeric = new(StringComparer.Ordinal)
    {
        ["0"] = Queued,
        ["1"] = Provisioning,
        ["2"] = Running,
        ["3"] = Paused,
        ["4"] = WaitingHuman,
        ["5"] = Completed,
        ["6"] = Failed,
        ["7"] = Cancelled,
    };

    private static readonly Dictionary<string, string> Canonical = new(StringComparer.OrdinalIgnoreCase)
    {
        [Queued] = Queued,
        [Provisioning] = Provisioning,
        [Running] = Running,
        [Paused] = Paused,
        [WaitingHuman] = WaitingHuman,
        [Completed] = Completed,
        [Failed] = Failed,
        [Cancelled] = Cancelled,
    };

    public static string Normalize(string? status)
    {
        if (string.IsNullOrWhiteSpace(status)) return Queued;
        var trimmed = status.Trim();
        if (LegacyNumeric.TryGetValue(trimmed, out var legacy)) return legacy;
        if (Canonical.TryGetValue(trimmed, out var canon)) return canon;
        return trimmed;
    }

    public static bool IsValid(string? status) =>
        Canonical.ContainsKey(Normalize(status));

    public static bool Is(string? status, string expected) =>
        string.Equals(Normalize(status), expected, StringComparison.Ordinal);

    public static bool IsAny(string? status, params string[] expected)
    {
        var normalized = Normalize(status);
        return expected.Any(e => string.Equals(normalized, e, StringComparison.Ordinal));
    }
}
