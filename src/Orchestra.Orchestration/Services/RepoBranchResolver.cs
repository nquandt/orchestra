using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Logging;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

public record BranchDiscoveryResult(string Branch, string Source);

/// <summary>
/// Resolves a repository's default trunk branch from GitHub/ADO APIs.
/// </summary>
public class RepoBranchResolver
{
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ILogger<RepoBranchResolver> _logger;

    public RepoBranchResolver(IHttpClientFactory httpClientFactory, ILogger<RepoBranchResolver> logger)
    {
        _httpClientFactory = httpClientFactory;
        _logger = logger;
    }

    /// <summary>
    /// True when the caller wants the repo's default trunk branch resolved at runtime.
    /// A branch literally named "default" is not treated as this sentinel.
    /// </summary>
    public static bool IsDefaultBranch(string? branch) =>
        string.IsNullOrWhiteSpace(branch)
        || branch.Equals(OrchestraDefaults.DefaultBranch, StringComparison.Ordinal);

    public async Task<BranchDiscoveryResult?> DiscoverAsync(
        string repoUrl,
        GitCredential? credential,
        CancellationToken ct = default)
    {
        var type = CredentialService.InferCredentialType(repoUrl);
        try
        {
            if (type == "github")
            {
                var branch = await DiscoverGitHubAsync(repoUrl, credential, ct);
                return branch is null ? null : new BranchDiscoveryResult(branch, "github");
            }

            if (type == "ado")
            {
                var branch = await DiscoverAdoAsync(repoUrl, credential, ct);
                return branch is null ? null : new BranchDiscoveryResult(branch, "ado");
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Remote branch discovery failed for {Repo}", repoUrl);
        }

        return null;
    }

    private async Task<string?> DiscoverGitHubAsync(
        string repoUrl,
        GitCredential? credential,
        CancellationToken ct)
    {
        var (owner, repo) = ParseGitHubRepo(repoUrl);
        using var client = CreateGitHubClient(credential?.Pat);
        var response = await client.GetAsync($"https://api.github.com/repos/{owner}/{repo}", ct);
        if (!response.IsSuccessStatusCode)
        {
            _logger.LogWarning(
                "GitHub repo lookup failed for {Owner}/{Repo}: {Status}",
                owner, repo, (int)response.StatusCode);
            return null;
        }

        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
        if (!doc.RootElement.TryGetProperty("default_branch", out var branchProp))
            return null;

        var branch = branchProp.GetString();
        return string.IsNullOrWhiteSpace(branch) ? null : branch;
    }

    private async Task<string?> DiscoverAdoAsync(
        string repoUrl,
        GitCredential? credential,
        CancellationToken ct)
    {
        if (credential is null)
        {
            _logger.LogWarning("ADO branch discovery requires credentials for {Repo}", repoUrl);
            return null;
        }

        var (org, project, repo) = ParseAdoRepo(repoUrl);
        using var client = CreateAdoClient(credential.Pat);
        var apiBase = AdoApiBase(org, project, repo);
        var response = await client.GetAsync($"{apiBase}?api-version=7.1", ct);
        if (!response.IsSuccessStatusCode)
        {
            _logger.LogWarning(
                "ADO repo lookup failed for {Org}/{Project}/{Repo}: {Status}",
                org, project, repo, (int)response.StatusCode);
            return null;
        }

        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
        if (!doc.RootElement.TryGetProperty("defaultBranch", out var branchProp))
            return null;

        var branch = StripRefPrefix(branchProp.GetString() ?? "");
        return string.IsNullOrWhiteSpace(branch) ? null : branch;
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

    private HttpClient CreateGitHubClient(string? pat)
    {
        var client = _httpClientFactory.CreateClient();
        client.DefaultRequestHeaders.UserAgent.ParseAdd("Orchestra-Agent");
        client.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
        if (!string.IsNullOrWhiteSpace(pat))
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", pat);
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
}
