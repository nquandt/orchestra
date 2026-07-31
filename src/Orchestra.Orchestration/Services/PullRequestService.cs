using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

public record PullRequestResult(string Url, int? PrId, string Provider);

/// <summary>Normalized PR state: open, merged, or closed (abandoned without merge).</summary>
public record PullRequestStatus(string State, string? MergeCommitSha = null);

public class PullRequestService
{
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly IConfiguration _config;
    private readonly ILogger<PullRequestService> _logger;

    public PullRequestService(
        IHttpClientFactory httpClientFactory,
        IConfiguration config,
        ILogger<PullRequestService> logger)
    {
        _httpClientFactory = httpClientFactory;
        _config = config;
        _logger = logger;
    }

    public async Task<PullRequestStatus> GetPullRequestStatusAsync(
        Job job,
        GitCredential credential,
        CancellationToken ct = default)
    {
        if (job.PrId is null)
            throw new InvalidOperationException("Job has no PrId — cannot check PR status.");

        var provider = job.PrProvider ?? credential.Type;
        if (provider.Equals("github", StringComparison.OrdinalIgnoreCase))
            return await GetGitHubPullRequestStatusAsync(job, credential, ct);
        if (provider.Equals("ado", StringComparison.OrdinalIgnoreCase))
            return await GetAdoPullRequestStatusAsync(job, credential, ct);

        throw new InvalidOperationException($"Unsupported PR provider: {provider}");
    }

    public async Task<PullRequestResult> CreatePullRequestAsync(
        Job job,
        GitCredential credential,
        string? titleOverride,
        string? descriptionOverride,
        CancellationToken ct = default)
    {
        var workBranch = StripRefPrefix(job.WorkBranch ?? $"orchestra/{job.Id}");
        var targetBranch = StripRefPrefix(job.Branch);
        var title = titleOverride?.Trim();
        if (string.IsNullOrEmpty(title))
            title = JobLifecycle.ResolvePrTitle(job);

        var description = descriptionOverride?.Trim();
        if (string.IsNullOrEmpty(description))
            description = PullRequestDescriptionBuilder.Compose(job, workBranch, ResolveDashboardBaseUrl());

        if (credential.Type.Equals("github", StringComparison.OrdinalIgnoreCase))
            return await CreateGitHubPullRequestAsync(job, credential, workBranch, targetBranch, title, description, ct);

        if (credential.Type.Equals("ado", StringComparison.OrdinalIgnoreCase))
            return await CreateAdoPullRequestAsync(job, credential, workBranch, targetBranch, title, description, ct);

        throw new InvalidOperationException($"Unsupported credential type: {credential.Type}");
    }

    /// <summary>Posts a top-level comment on the job's PR (GitHub issue comment / ADO thread).</summary>
    public async Task PostPullRequestCommentAsync(
        Job job,
        GitCredential credential,
        string comment,
        CancellationToken ct = default)
    {
        if (job.PrId is null)
            throw new InvalidOperationException("Job has no PrId — cannot post PR comment.");

        var provider = job.PrProvider ?? credential.Type;
        if (provider.Equals("github", StringComparison.OrdinalIgnoreCase))
        {
            var (owner, repo) = ParseGitHubRepo(job.RepoUrl);
            var client = CreateGitHubClient(credential.Pat);
            var json = JsonSerializer.Serialize(new { body = comment });
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            var response = await client.PostAsync(
                $"https://api.github.com/repos/{owner}/{repo}/issues/{job.PrId}/comments",
                content,
                ct);
            var body = await response.Content.ReadAsStringAsync(ct);
            if (!response.IsSuccessStatusCode)
                throw new InvalidOperationException($"GitHub PR comment failed ({(int)response.StatusCode}): {Truncate(body, 500)}");
            return;
        }

        if (provider.Equals("ado", StringComparison.OrdinalIgnoreCase))
        {
            var (org, project, repo) = ParseAdoRepo(job.RepoUrl);
            var client = CreateAdoClient(credential.Pat);
            var apiBase = AdoApiBase(org, project, repo);
            var payload = new
            {
                comments = new[] { new { parentCommentId = 0, content = comment, commentType = 1 } },
                status = 1, // active
            };
            var json = JsonSerializer.Serialize(payload);
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            var response = await client.PostAsync(
                $"{apiBase}/pullRequests/{job.PrId}/threads?api-version=7.1",
                content,
                ct);
            var body = await response.Content.ReadAsStringAsync(ct);
            if (!response.IsSuccessStatusCode)
                throw new InvalidOperationException($"ADO PR comment failed ({(int)response.StatusCode}): {Truncate(body, 500)}");
            return;
        }

        throw new InvalidOperationException($"Unsupported PR provider: {provider}");
    }

    /// <summary>
    /// Completes (merges) the job's pull request.
    ///
    /// Authorization is NOT decided here — every caller must pass
    /// <c>Orchestra.Api.Identity.MergeAuthority.Authorize</c> first, which is the single call site
    /// the merge policy lives behind. This method performs the merge and nothing else.
    /// </summary>
    public async Task<string?> MergePullRequestAsync(
        Job job,
        GitCredential credential,
        string? commitMessage = null,
        CancellationToken ct = default)
    {
        if (job.PrId is null)
            throw new InvalidOperationException("Job has no PrId — cannot merge.");

        var provider = job.PrProvider ?? credential.Type;

        if (provider.Equals("github", StringComparison.OrdinalIgnoreCase))
        {
            var (owner, repo) = ParseGitHubRepo(job.RepoUrl);
            var client = CreateGitHubClient(credential.Pat);
            var payload = new
            {
                merge_method = "squash",
                commit_title = commitMessage ?? $"Merge pull request #{job.PrId}",
            };
            var json = JsonSerializer.Serialize(payload);
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            var response = await client.PutAsync(
                $"https://api.github.com/repos/{owner}/{repo}/pulls/{job.PrId}/merge", content, ct);
            var body = await response.Content.ReadAsStringAsync(ct);
            if (!response.IsSuccessStatusCode)
                throw new InvalidOperationException($"GitHub PR merge failed ({(int)response.StatusCode}): {Truncate(body, 500)}");

            using var doc = JsonDocument.Parse(body);
            return doc.RootElement.TryGetProperty("sha", out var sha) ? sha.GetString() : null;
        }

        if (provider.Equals("ado", StringComparison.OrdinalIgnoreCase))
        {
            var (org, project, repo) = ParseAdoRepo(job.RepoUrl);
            var client = CreateAdoClient(credential.Pat);
            var apiBase = AdoApiBase(org, project, repo);
            var payload = new
            {
                status = "completed",
                lastMergeSourceCommit = new { commitId = job.GitCommitSha },
                completionOptions = new { squashMerge = true, deleteSourceBranch = false },
            };
            var json = JsonSerializer.Serialize(payload);
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            var response = await client.PatchAsync(
                $"{apiBase}/pullRequests/{job.PrId}?api-version=7.1", content, ct);
            var body = await response.Content.ReadAsStringAsync(ct);
            if (!response.IsSuccessStatusCode)
                throw new InvalidOperationException($"ADO PR merge failed ({(int)response.StatusCode}): {Truncate(body, 500)}");

            using var doc = JsonDocument.Parse(body);
            return doc.RootElement.TryGetProperty("lastMergeCommit", out var mergeCommit)
                && mergeCommit.TryGetProperty("commitId", out var commitId)
                ? commitId.GetString()
                : null;
        }

        throw new InvalidOperationException($"Unsupported PR provider: {provider}");
    }

    /// <summary>
    /// Public web UI base URL (SPA is served from the API host). Used for PR body links.
    /// </summary>
    private string ResolveDashboardBaseUrl()
    {
        foreach (var key in new[] { "Orchestra:PublicUrl", "Orchestra:ApiUrl" })
        {
            var url = _config[key]?.Trim();
            if (!string.IsNullOrEmpty(url))
                return url.TrimEnd('/');
        }
        return string.Empty;
    }

    private async Task<PullRequestResult> CreateGitHubPullRequestAsync(
        Job job,
        GitCredential credential,
        string workBranch,
        string targetBranch,
        string title,
        string description,
        CancellationToken ct)
    {
        var (owner, repo) = ParseGitHubRepo(job.RepoUrl);
        var client = CreateGitHubClient(credential.Pat);

        var payload = new
        {
            title,
            body = description,
            head = workBranch,
            @base = targetBranch
        };

        var json = JsonSerializer.Serialize(payload);
        using var content = new StringContent(json, Encoding.UTF8, "application/json");
        var response = await client.PostAsync(
            $"https://api.github.com/repos/{owner}/{repo}/pulls",
            content,
            ct);

        var body = await response.Content.ReadAsStringAsync(ct);
        if (!response.IsSuccessStatusCode)
        {
            _logger.LogError("GitHub PR create failed ({Status}): {Body}", (int)response.StatusCode, body);
            if (response.StatusCode == System.Net.HttpStatusCode.UnprocessableEntity)
            {
                var existing = await TryFindGitHubPullRequestAsync(client, owner, repo, workBranch, ct);
                if (existing is not null) return existing;
            }
            throw new InvalidOperationException(ParseGitHubError(body, response.StatusCode));
        }

        using var doc = JsonDocument.Parse(body);
        var url = doc.RootElement.GetProperty("html_url").GetString()
            ?? throw new InvalidOperationException("GitHub response missing html_url");
        int? prId = doc.RootElement.TryGetProperty("number", out var num) ? num.GetInt32() : null;
        return new PullRequestResult(url, prId, "github");
    }

    private async Task<PullRequestResult> CreateAdoPullRequestAsync(
        Job job,
        GitCredential credential,
        string workBranch,
        string targetBranch,
        string title,
        string description,
        CancellationToken ct)
    {
        var (org, project, repo) = ParseAdoRepo(job.RepoUrl);
        var client = CreateAdoClient(credential.Pat);
        var apiBase = AdoApiBase(org, project, repo);

        var payload = new
        {
            sourceRefName = ToAdoRef(workBranch),
            targetRefName = ToAdoRef(targetBranch),
            title,
            description
        };

        var json = JsonSerializer.Serialize(payload);
        using var content = new StringContent(json, Encoding.UTF8, "application/json");
        var url = $"{apiBase}/pullrequests?api-version=7.1";
        var response = await client.PostAsync(url, content, ct);
        var body = await response.Content.ReadAsStringAsync(ct);

        if (!response.IsSuccessStatusCode)
        {
            _logger.LogError("ADO PR create failed ({Status}): {Body}", (int)response.StatusCode, body);
            var existing = await TryFindAdoPullRequestAsync(client, apiBase, workBranch, ct);
            if (existing is not null) return existing;
            throw new InvalidOperationException($"ADO PR create failed ({(int)response.StatusCode}): {Truncate(body, 500)}");
        }

        using var doc = JsonDocument.Parse(body);
        var prUrl = doc.RootElement.TryGetProperty("url", out var u) ? u.GetString() : null;
        int? prId = doc.RootElement.TryGetProperty("pullRequestId", out var id) ? id.GetInt32() : null;

        if (doc.RootElement.TryGetProperty("_links", out var links)
            && links.TryGetProperty("web", out var web)
            && web.TryGetProperty("href", out var href))
        {
            prUrl = href.GetString();
        }

        if (string.IsNullOrEmpty(prUrl))
            prUrl = $"https://dev.azure.com/{org}/{project}/_git/{repo}/pullrequest/{prId}";

        return new PullRequestResult(prUrl!, prId, "ado");
    }

    private static (string Owner, string Repo) ParseGitHubRepo(string repoUrl)
    {
        var match = Regex.Match(repoUrl, @"github\.com[:/](?<owner>[^/]+)/(?<repo>[^/.]+)", RegexOptions.IgnoreCase);
        if (!match.Success)
            throw new InvalidOperationException($"Could not parse GitHub repo URL: {repoUrl}");
        return (match.Groups["owner"].Value, match.Groups["repo"].Value);
    }

    private static (string Org, string Project, string Repo) ParseAdoRepo(string repoUrl)
    {
        var devAzure = Regex.Match(repoUrl,
            @"dev\.azure\.com/(?<org>[^/]+)/(?<project>[^/]+)/_git/(?<repo>[^/?]+)",
            RegexOptions.IgnoreCase);
        if (devAzure.Success)
            return (devAzure.Groups["org"].Value, devAzure.Groups["project"].Value, devAzure.Groups["repo"].Value);

        var legacy = Regex.Match(repoUrl,
            @"(?<org>[^./]+)\.visualstudio\.com/(?<project>[^/]+)/_git/(?<repo>[^/?]+)",
            RegexOptions.IgnoreCase);
        if (legacy.Success)
            return (legacy.Groups["org"].Value, legacy.Groups["project"].Value, legacy.Groups["repo"].Value);

        throw new InvalidOperationException($"Could not parse Azure DevOps repo URL: {repoUrl}");
    }

    private HttpClient CreateGitHubClient(string pat)
    {
        var client = _httpClientFactory.CreateClient();
        client.DefaultRequestHeaders.UserAgent.ParseAdd("Orchestra-Agent");
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", pat);
        client.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
        return client;
    }

    private HttpClient CreateAdoClient(string pat)
    {
        var client = _httpClientFactory.CreateClient();
        client.DefaultRequestHeaders.Accept.ParseAdd("application/json");
        var auth = Convert.ToBase64String(Encoding.ASCII.GetBytes($":{pat}"));
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Basic", auth);
        return client;
    }

    private static string AdoApiBase(string org, string project, string repo) =>
        $"https://dev.azure.com/{Uri.EscapeDataString(org)}/{Uri.EscapeDataString(project)}/_apis/git/repositories/{Uri.EscapeDataString(repo)}";

    private static string StripRefPrefix(string branch) =>
        branch.StartsWith("refs/heads/", StringComparison.OrdinalIgnoreCase)
            ? branch["refs/heads/".Length..]
            : branch;

    private static string ToAdoRef(string branch) =>
        branch.StartsWith("refs/", StringComparison.OrdinalIgnoreCase)
            ? branch
            : $"refs/heads/{branch}";

    private async Task<PullRequestResult?> TryFindGitHubPullRequestAsync(
        HttpClient client, string owner, string repo, string headBranch, CancellationToken ct)
    {
        var head = $"{owner}:{headBranch}";
        var response = await client.GetAsync(
            $"https://api.github.com/repos/{owner}/{repo}/pulls?state=open&head={Uri.EscapeDataString(head)}",
            ct);
        if (!response.IsSuccessStatusCode) return null;
        var body = await response.Content.ReadAsStringAsync(ct);
        using var doc = JsonDocument.Parse(body);
        if (doc.RootElement.GetArrayLength() == 0) return null;
        var pr = doc.RootElement[0];
        var url = pr.GetProperty("html_url").GetString();
        int? prId = pr.TryGetProperty("number", out var num) ? num.GetInt32() : null;
        return url is null ? null : new PullRequestResult(url, prId, "github");
    }

    private static async Task<PullRequestResult?> TryFindAdoPullRequestAsync(
        HttpClient client, string apiBase, string sourceBranch, CancellationToken ct)
    {
        var sourceRef = Uri.EscapeDataString(ToAdoRef(sourceBranch));
        var response = await client.GetAsync(
            $"{apiBase}/pullrequests?searchCriteria.status=active&searchCriteria.sourceRefName={sourceRef}&api-version=7.1",
            ct);
        if (!response.IsSuccessStatusCode) return null;

        var body = await response.Content.ReadAsStringAsync(ct);
        using var doc = JsonDocument.Parse(body);
        if (!doc.RootElement.TryGetProperty("value", out var items) || items.GetArrayLength() == 0)
            return null;

        var pr = items[0];
        int? prId = pr.TryGetProperty("pullRequestId", out var id) ? id.GetInt32() : null;
        string? url = null;
        if (pr.TryGetProperty("_links", out var links)
            && links.TryGetProperty("web", out var web)
            && web.TryGetProperty("href", out var href))
        {
            url = href.GetString();
        }

        return url is null ? null : new PullRequestResult(url, prId, "ado");
    }

    private static string ParseGitHubError(string body, System.Net.HttpStatusCode status)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("message", out var msg))
                return $"GitHub PR create failed ({(int)status}): {msg.GetString()}";
        }
        catch { }
        return $"GitHub PR create failed ({(int)status}): {Truncate(body, 500)}";
    }

    private async Task<PullRequestStatus> GetGitHubPullRequestStatusAsync(
        Job job, GitCredential credential, CancellationToken ct)
    {
        var (owner, repo) = ParseGitHubRepo(job.RepoUrl);
        var client = CreateGitHubClient(credential.Pat);
        var response = await client.GetAsync(
            $"https://api.github.com/repos/{owner}/{repo}/pulls/{job.PrId}",
            ct);
        var body = await response.Content.ReadAsStringAsync(ct);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException($"GitHub PR status failed ({(int)response.StatusCode}): {Truncate(body, 500)}");

        using var doc = JsonDocument.Parse(body);
        var state = doc.RootElement.GetProperty("state").GetString() ?? "open";
        var merged = doc.RootElement.TryGetProperty("merged", out var m) && m.GetBoolean();
        string? mergeSha = doc.RootElement.TryGetProperty("merge_commit_sha", out var sha)
            ? sha.GetString()
            : null;

        if (state == "closed")
            return new PullRequestStatus(merged ? "merged" : "closed", mergeSha);
        return new PullRequestStatus("open");
    }

    private async Task<PullRequestStatus> GetAdoPullRequestStatusAsync(
        Job job, GitCredential credential, CancellationToken ct)
    {
        var (org, project, repo) = ParseAdoRepo(job.RepoUrl);
        var client = CreateAdoClient(credential.Pat);
        var apiBase = AdoApiBase(org, project, repo);
        var response = await client.GetAsync(
            $"{apiBase}/pullrequests/{job.PrId}?api-version=7.1",
            ct);
        var body = await response.Content.ReadAsStringAsync(ct);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException($"ADO PR status failed ({(int)response.StatusCode}): {Truncate(body, 500)}");

        using var doc = JsonDocument.Parse(body);
        var status = doc.RootElement.TryGetProperty("status", out var s)
            ? s.GetString()?.ToLowerInvariant()
            : "active";

        return status switch
        {
            "completed" => new PullRequestStatus("merged"),
            "abandoned" => new PullRequestStatus("closed"),
            _ => new PullRequestStatus("open"),
        };
    }

    private static string Truncate(string value, int max) =>
        value.Length <= max ? value : value[..max] + "…";
}
