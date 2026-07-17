using System.Text.RegularExpressions;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Composes GitHub/ADO pull request bodies from persisted job handoff data.
/// </summary>
public static partial class PullRequestDescriptionBuilder
{
    public static string Compose(Job job, string workBranch, string dashboardBaseUrl)
    {
        var agentBody = (job.PrDescription ?? job.ResultSummary)?.Trim();
        if (string.IsNullOrEmpty(agentBody))
            agentBody = "_No summary captured._";

        var baseUrl = dashboardBaseUrl.TrimEnd('/');
        var orchestraSection = BuildOrchestraSection(job.Id, baseUrl);
        var footer = BuildFooter(baseUrl);
        var sha = string.IsNullOrEmpty(job.GitCommitSha) ? "_unknown_" : $"`{job.GitCommitSha}`";
        var branchLine = $"**Branch:** `{workBranch}` → `{job.Branch}` · **Commit:** {sha}";

        if (IsRichBody(agentBody))
        {
            return $"""
                {orchestraSection}

                {agentBody}

                ---

                {branchLine}

                {footer}
                """;
        }

        return $"""
            {orchestraSection}

            ## Summary
            {agentBody}

            ## Branch
            `{workBranch}` → `{job.Branch}`

            ## Commit
            {sha}

            ---
            {footer}
            """;
    }

    /// <summary>
    /// True when the handoff body already has PR structure — avoid wrapping it again.
    /// </summary>
    public static bool IsRichBody(string body)
    {
        if (string.IsNullOrWhiteSpace(body)) return false;
        if (body.Contains("\n## ", StringComparison.Ordinal)) return true;
        if (body.StartsWith("## ", StringComparison.Ordinal)) return true;
        if (body.Contains("## Changes", StringComparison.Ordinal)) return true;
        if (body.Contains("## What changed", StringComparison.Ordinal)) return true;
        if (body.Length > 200 && !IsActivityOnlySummary(body)) return true;
        return false;
    }

    /// <summary>
    /// Mechanical worker stats with no agent narrative (e.g. "1 commit pushed to orchestra/abc").
    /// </summary>
    public static bool IsActivityOnlySummary(string body) =>
        ActivityOnlySummaryRegex().IsMatch(body.Trim());

    private static string BuildOrchestraSection(string jobId, string baseUrl) =>
        baseUrl.Length > 0
            ? $"""
              ## Orchestra
              - [View job `{jobId}`]({baseUrl}/jobs/{jobId})
              - [Open dashboard]({baseUrl}/)
              """
            : $"""
              ## Orchestra
              - Job: `{jobId}` _(set `Orchestra:PublicUrl` to link back to the dashboard)_
              """;

    private static string BuildFooter(string baseUrl) =>
        baseUrl.Length > 0
            ? $"Created by [Orchestra]({baseUrl}/)"
            : "*Created by Orchestra*";

    [GeneratedRegex(@"^\d+\s+commits?\s+pushed\s+to\s+orchestra/", RegexOptions.IgnoreCase)]
    private static partial Regex ActivityOnlySummaryRegex();
}
