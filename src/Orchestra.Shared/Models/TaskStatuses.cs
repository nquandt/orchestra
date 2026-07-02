namespace Orchestra.Shared.Models;

/// <summary>Task status values stored as PascalCase strings in SQL (never enum ordinals).</summary>
public static class TaskStatuses
{
    public const string Pending = "Pending";
    public const string Ready = "Ready";
    public const string Assigned = "Assigned";
    public const string WaitingHuman = "WaitingHuman";
    public const string InReview = "InReview";
    public const string Completed = "Completed";
    public const string Failed = "Failed";
    public const string Cancelled = "Cancelled";

    private static readonly Dictionary<string, string> LegacyNumeric = new(StringComparer.Ordinal)
    {
        ["0"] = Pending,
        ["1"] = Ready,
        ["2"] = Assigned,
        ["3"] = WaitingHuman,
        ["4"] = InReview,
        ["5"] = Completed,
        ["6"] = Failed,
        ["7"] = Cancelled,
    };

    private static readonly Dictionary<string, string> Canonical = new(StringComparer.OrdinalIgnoreCase)
    {
        [Pending] = Pending,
        [Ready] = Ready,
        [Assigned] = Assigned,
        [WaitingHuman] = WaitingHuman,
        [InReview] = InReview,
        [Completed] = Completed,
        [Failed] = Failed,
        [Cancelled] = Cancelled,
    };

    public static string Normalize(string? status)
    {
        if (string.IsNullOrWhiteSpace(status)) return Pending;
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
