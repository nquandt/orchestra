namespace Orchestra.Orchestration.Services;

/// <summary>
/// URL building for the Azure DevOps REST API.
/// </summary>
public static class AdoUrl
{
    /// <summary>
    /// Percent-encode one path segment that was parsed out of a stored repo URL.
    /// </summary>
    /// <remarks>
    /// Repo URLs are stored exactly as the user pasted them, and the ADO web UI hands out
    /// the already-encoded form — a project named "Augmented Engineering Community of
    /// Practice" arrives as "Augmented%20Engineering%20...". Segments parsed back out of
    /// such a URL are therefore already encoded, and escaping them a second time turns
    /// "%20" into "%2520", naming a project ADO has never heard of. Every call built that
    /// way 404s.
    ///
    /// That failure was silent and expensive: <see cref="RepoBranchResolver"/> treats a
    /// non-success response as "could not discover", falls back to the project row's
    /// recorded branch, and the job then tried to clone a branch the remote did not have —
    /// surfacing three layers away as "repository preparation failed — cannot run agent
    /// without git" on every job against that repo.
    ///
    /// Unescaping first normalizes both spellings (raw spaces and "%20") to the same
    /// single-encoded segment, so a URL in either form resolves to the same API path.
    /// </remarks>
    public static string EncodeSegment(string segment) =>
        Uri.EscapeDataString(Uri.UnescapeDataString(segment));

    /// <summary>Base URL for the git-repository APIs of one ADO repo.</summary>
    public static string RepositoryApiBase(string org, string project, string repo) =>
        $"https://dev.azure.com/{EncodeSegment(org)}/{EncodeSegment(project)}/_apis/git/repositories/{EncodeSegment(repo)}";
}
