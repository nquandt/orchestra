using Orchestra.Api.Identity;
using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Api.Endpoints;

/// <summary>
/// A person's own preferences.
///
/// <para>There is no id in any route here, and that is the access rule rather than an omission: the
/// principal always comes from <see cref="ICurrentPrincipal"/>, so "read/write my preferences" is
/// the only expressible operation. Accepting a principal id from the caller would turn this into an
/// administrative surface that nothing in the product currently wants, and would need a whole
/// authority model to be safe — ADR-16 removed the platform-administrator role, so there is no one
/// to hold it.</para>
///
/// <para>Responses distinguish <c>null</c> (no explicit choice) from <c>false</c>. The client shows
/// the deployment default in the null case rather than pretending the user chose it.</para>
/// </summary>
public static class PreferencesEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        app.MapGet("/api/me/preferences", async (
            ICurrentPrincipal currentPrincipal,
            UserPreferencesRepository prefs,
            IConfiguration config,
            CancellationToken ct) =>
        {
            var info = await currentPrincipal.GetAsync(ct);
            if (info is null) return Results.Unauthorized();

            var row = await prefs.GetAsync(info.Principal.Id);
            return Results.Ok(new UserPreferencesResponse(
                SessionAutoPush: row?.SessionAutoPush,
                // Surfaced so the UI can say what "use the default" actually means today, instead of
                // showing an unexplained tri-state.
                DefaultSessionAutoPush: ResolveDeploymentAutoPush(config)));
        })
            .Produces<UserPreferencesResponse>()
            .Produces(StatusCodes.Status401Unauthorized);

        app.MapPut("/api/me/preferences", async (
            UpdateUserPreferencesRequest req,
            ICurrentPrincipal currentPrincipal,
            UserPreferencesRepository prefs,
            IConfiguration config,
            CancellationToken ct) =>
        {
            var info = await currentPrincipal.GetAsync(ct);
            if (info is null) return Results.Unauthorized();

            await prefs.SaveAsync(new UserPreferences
            {
                PrincipalId = info.Principal.Id,
                SessionAutoPush = req.SessionAutoPush,
            });

            return Results.Ok(new UserPreferencesResponse(
                SessionAutoPush: req.SessionAutoPush,
                DefaultSessionAutoPush: ResolveDeploymentAutoPush(config)));
        })
            .Produces<UserPreferencesResponse>()
            .Produces(StatusCodes.Status401Unauthorized);
    }

    /// <summary>
    /// The deployment-wide fallback. Absent means off — publishing to a shared remote is opt-in.
    /// </summary>
    public static bool ResolveDeploymentAutoPush(IConfiguration config)
    {
        var raw = config["Orchestra:Sessions:AutoPush"];
        return !string.IsNullOrWhiteSpace(raw)
            && (raw.Equals("true", StringComparison.OrdinalIgnoreCase)
                || raw == "1"
                || raw.Equals("yes", StringComparison.OrdinalIgnoreCase));
    }
}

/// <param name="SessionAutoPush">Null = no explicit choice; the deployment default applies.</param>
/// <param name="DefaultSessionAutoPush">What null currently resolves to.</param>
public record UserPreferencesResponse(bool? SessionAutoPush, bool DefaultSessionAutoPush);

public record UpdateUserPreferencesRequest(bool? SessionAutoPush);
