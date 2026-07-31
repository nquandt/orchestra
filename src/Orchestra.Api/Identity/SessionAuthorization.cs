using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Api.Identity;

/// <summary>
/// What the caller may do with one session. Ordered from least to most authority.
/// </summary>
public enum SessionAccess
{
    /// <summary>The session does not exist, or the caller may not read it. The two are indistinguishable
    /// from outside on purpose, so session ids stay non-enumerable.</summary>
    None,

    /// <summary>May read the transcript and stream its events. May not inject a turn.</summary>
    Read,

    /// <summary>May steer: follow-up, open a PR, end the session.</summary>
    Steer,

    /// <summary>The creating principal: may additionally change visibility and manage shares.</summary>
    Own,
}

/// <summary>The resolved session plus what the caller may do with it.</summary>
public sealed record SessionAuthorizationResult(Job? Session, SessionAccess Access)
{
    public bool CanRead => Access >= SessionAccess.Read;
    public bool CanSteer => Access >= SessionAccess.Steer;
    public bool IsOwner => Access == SessionAccess.Own;
}

/// <summary>
/// The single place the session permission rules are evaluated, so that the 404-unreadable /
/// 403-forbidden distinction is made once rather than re-derived at each of the five session verbs.
///
/// <para><b>Why readability and authority are separate steps.</b> "Not found" and "not yours" must be
/// indistinguishable to a caller who cannot read the row, but a caller who <i>can</i> read it and is
/// merely not permitted to act deserves a truthful 403 — telling them "not found" for a session they
/// are actively watching is a bug report waiting to happen. That is only expressible if the read check
/// is separable from the fetch, which is what this class provides.</para>
/// </summary>
public sealed class SessionAuthorization
{
    private readonly JobRepository _jobs;
    private readonly SessionShareRepository _shares;
    private readonly ProjectRepository _projects;

    public SessionAuthorization(JobRepository jobs, SessionShareRepository shares, ProjectRepository projects)
    {
        _jobs = jobs;
        _shares = shares;
        _projects = projects;
    }

    /// <summary>
    /// Resolve an id to a remote session and decide what <paramref name="scope"/> may do with it.
    /// Autonomous jobs are invisible through this surface, exactly as they were before phase 6.
    /// </summary>
    public async Task<SessionAuthorizationResult> ResolveAsync(AccessScope scope, string id)
    {
        // The readable path. A row the caller cannot read comes back null here even though it exists,
        // which is what produces the 404.
        var session = await _jobs.GetByIdAsync(scope, id);
        if (session is null || !JobSessionKinds.IsRemote(session))
            return new SessionAuthorizationResult(null, SessionAccess.None);

        // A System scope is the platform acting on its own behalf; it has no principal to compare against.
        if (scope.IsSystem)
            return new SessionAuthorizationResult(session, SessionAccess.Steer);

        if (!string.IsNullOrEmpty(scope.PrincipalId) && session.ActorId == scope.PrincipalId)
            return new SessionAuthorizationResult(session, SessionAccess.Own);

        var share = string.IsNullOrEmpty(scope.PrincipalId)
            ? null
            : await _shares.GetAsync(scope, id, scope.PrincipalId);

        // A collaborator steers an agent, and that agent acts on the project with its own authority.
        // Without the project-read precondition, someone who cannot read a repository could direct an
        // agent to read it for them (AQ-02). Re-checked here at every use, not just when the share was
        // granted, because project access can be revoked in between.
        if (ShareRoles.IsCollaborator(share?.Role) && await HasProjectReadAsync(scope, session))
            return new SessionAuthorizationResult(session, SessionAccess.Steer);

        // Readable — via a viewer share, team visibility, or project visibility — but not steerable.
        return new SessionAuthorizationResult(session, SessionAccess.Read);
    }

    /// <summary>
    /// Whether the caller currently holds read on the session's project.
    ///
    /// <para>A session with no project is not a loophole: it has no repository and no project authority
    /// to borrow, so there is nothing for the precondition to protect and a collaborator share on it
    /// stands on its own.</para>
    /// </summary>
    private async Task<bool> HasProjectReadAsync(AccessScope scope, Job session)
    {
        if (RootProject.IsRoot(session.ProjectId)) return true;
        return await _projects.GetByIdAsync(scope, session.ProjectId!) is not null;
    }
}
