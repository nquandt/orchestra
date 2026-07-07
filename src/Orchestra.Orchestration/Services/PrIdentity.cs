using System.Text.RegularExpressions;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Backfills PrId / PrProvider on jobs created before those columns were persisted.
/// </summary>
public static class PrIdentity
{
    public static bool HydrateFromUrl(Job job)
    {
        if (string.IsNullOrEmpty(job.PrUrl))
            return job.PrId is not null && !string.IsNullOrEmpty(job.PrProvider);

        if (job.PrId is not null && !string.IsNullOrEmpty(job.PrProvider))
            return true;

        var github = Regex.Match(
            job.PrUrl,
            @"github\.com/[^/]+/[^/]+/pull/(?<id>\d+)",
            RegexOptions.IgnoreCase);
        if (github.Success && int.TryParse(github.Groups["id"].Value, out var ghId))
        {
            job.PrId ??= ghId;
            job.PrProvider ??= "github";
            return true;
        }

        var ado = Regex.Match(
            job.PrUrl,
            @"pullrequest/(?<id>\d+)",
            RegexOptions.IgnoreCase);
        if (ado.Success && int.TryParse(ado.Groups["id"].Value, out var adoId))
        {
            job.PrId ??= adoId;
            job.PrProvider ??= "ado";
            return true;
        }

        job.PrProvider ??= CredentialService.InferCredentialType(job.RepoUrl);
        return job.PrId is not null;
    }
}
