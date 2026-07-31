namespace Orchestra.Domain.Models;

/// <summary>
/// Encodes and decodes <see cref="AgentIdentity.SourceRef"/>, the provenance of a declared identity's
/// current capability set: which repo declared it, at which commit, from which file.
///
/// Format: <c>{repoUrl}#{commitSha}:{filePath}</c>, with the commit omitted as
/// <c>{repoUrl}#:{filePath}</c> when unknown. It is stored as one string because the baseline
/// schema gives declared identities a single <c>SourceRef</c> column, and phase 4 adds no DDL.
/// The repo URL comes first so the value sorts and reads repo-first.
/// </summary>
public static class AgentSourceRef
{
    public static string Format(string repoUrl, string? commitSha, string filePath) =>
        $"{Normalize(repoUrl)}#{commitSha ?? string.Empty}:{filePath}";

    /// <summary>Parses a SourceRef. Returns null for a value that does not carry the expected shape.</summary>
    public static (string RepoUrl, string? CommitSha, string FilePath)? Parse(string? sourceRef)
    {
        if (string.IsNullOrWhiteSpace(sourceRef)) return null;

        var hash = sourceRef.IndexOf('#');
        if (hash < 0) return null;

        var repoUrl = sourceRef[..hash];
        var rest = sourceRef[(hash + 1)..];

        var colon = rest.IndexOf(':');
        if (colon < 0) return null;

        var commit = rest[..colon];
        var filePath = rest[(colon + 1)..];

        return (repoUrl, string.IsNullOrEmpty(commit) ? null : commit, filePath);
    }

    /// <summary>True when this SourceRef was recorded from the given repo.</summary>
    public static bool MatchesRepo(string? sourceRef, string repoUrl)
    {
        var parsed = Parse(sourceRef);
        return parsed is not null && SameRepo(parsed.Value.RepoUrl, repoUrl);
    }

    /// <summary>
    /// Whether two repo URLs name the same repo.
    ///
    /// The single definition of repo equality. Comparing normalized URLs with <c>==</c> at a call
    /// site is case-sensitive and silently disagrees with this: a repo could be judged the same for
    /// identity ownership but different for reconciliation admission. Both directions fail closed,
    /// so that was never a hole — but it produced a refusal nobody could explain. Route every repo
    /// comparison through here.
    /// </summary>
    public static bool SameRepo(string? left, string? right) =>
        string.Equals(Normalize(left ?? string.Empty), Normalize(right ?? string.Empty), StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Canonicalises a repo URL for comparison. The same repo is routinely written with and without
    /// a trailing <c>.git</c> or slash; treating those as different repos would let one spelling
    /// disable identities declared under another.
    /// </summary>
    public static string Normalize(string repoUrl)
    {
        var trimmed = (repoUrl ?? string.Empty).Trim().TrimEnd('/');
        if (trimmed.EndsWith(".git", StringComparison.OrdinalIgnoreCase))
            trimmed = trimmed[..^4];
        return trimmed;
    }
}
