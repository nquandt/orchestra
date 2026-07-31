namespace Orchestra.Domain.Models;

/// <summary>
/// Row visibility within a tenant. Tenancy is a separate, non-negotiable predicate — widening
/// visibility to <see cref="Team"/> never reaches outside the owning tenant.
/// </summary>
public static class Visibilities
{
    /// <summary>Only the creating principal, plus anyone holding an explicit share.</summary>
    public const string Private = "private";

    /// <summary>Anyone who can read the owning project.</summary>
    public const string Project = "project";

    /// <summary>Anyone in the owning team.</summary>
    public const string Team = "team";

    /// <summary>Valid values for a <c>Jobs</c> row. A session is a Jobs row, so this covers both.</summary>
    public static readonly string[] ForJobs = [Private, Project, Team];

    /// <summary>Valid values for a <c>Projects</c> row — a project has no project to be visible to.</summary>
    public static readonly string[] ForProjects = [Team, Private];

    public static bool IsValidForJob(string? value) =>
        value is not null && ForJobs.Contains(value, StringComparer.OrdinalIgnoreCase);

    public static string? NormalizeForJob(string? value) =>
        ForJobs.FirstOrDefault(v => string.Equals(v, value, StringComparison.OrdinalIgnoreCase));

    /// <summary>
    /// The default visibility for a new job, <b>keyed on the actor rather than the row type</b>
    /// (ADR-16 decision 7).
    ///
    /// <para>A session is just a <c>Jobs</c> row, so one blanket default would necessarily be wrong for
    /// one of the two cases: a person's remote session is a working transcript and belongs private,
    /// while a private-by-default agent transcript would be an observability regression exactly when
    /// fleet supervision matters most.</para>
    /// </summary>
    public static string DefaultForActor(string? actorType) =>
        string.Equals(actorType, ActorTypes.User, StringComparison.OrdinalIgnoreCase)
            ? Private
            : Team;
}
