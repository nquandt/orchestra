namespace Orchestra.Domain.Models;

/// <summary>
/// Per-person settings, keyed on the principal.
///
/// <para>Every preference is <b>nullable</b>, and null means "no explicit choice" rather than "off".
/// That distinction is the whole point: settings resolve <i>user preference → deployment default</i>,
/// so an unset value has to fall through to the deployment rather than silently override it with a
/// CLR default. A non-nullable <c>bool</c> here would make "never chosen" indistinguishable from
/// "deliberately disabled", and would quietly pin every new user to <c>false</c> the moment any row
/// was created for an unrelated preference.</para>
///
/// <para>Not tenant-scoped, because <see cref="PrincipalId"/> already is: the same human is a
/// different principal in each tenant (see <c>UQ_Users_TenantId_IdpSubject</c>). Carrying TenantId
/// as well would create two sources of truth that can disagree.</para>
/// </summary>
public class UserPreferences
{
    public string PrincipalId { get; set; } = "";

    /// <summary>
    /// Push the session's work branch automatically at turn and session end.
    /// Null defers to <c>Orchestra:Sessions:AutoPush</c>.
    /// </summary>
    public bool? SessionAutoPush { get; set; }

    public DateTime UpdatedAt { get; set; }
}
