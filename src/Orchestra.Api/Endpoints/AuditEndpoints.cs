using Orchestra.Api.Identity;
using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Api.Endpoints;

/// <summary>
/// The tenant audit log — what a principal was <i>permitted</i> to do at a past moment, which current
/// grant tables cannot answer (ADR-16 decision 9).
///
/// <para><b>Control-plane records are not reachable here at all.</b> They live in a separate
/// <c>PlatformAuditEvents</c> table with no repository method behind this endpoint, so a tenant cannot
/// see, alter, or hide platform actions taken on it. That separation is structural rather than a
/// filter, because a filter is one bad predicate away from leaking.</para>
/// </summary>
public static class AuditEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        app.MapGet("/api/audit", async (
            string? subjectType,
            string? subjectId,
            string? actorId,
            DateTime? since,
            DateTime? until,
            AuditRepository audit,
            TeamRepository teams,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            // Readable by a team owner/admin (there is no tenant-admin role yet — see the phase-7
            // handoff). An agent principal never reads the audit log: it is the record of authority
            // changes made about agents, and letting one read it inverts that.
            if (!await CanReadAuditAsync(scope, teams))
                return Results.Json(
                    new ErrorResponse("Reading the audit log requires the 'owner' or 'admin' role in at least one team."),
                    statusCode: StatusCodes.Status403Forbidden);

            var events = await audit.ListAsync(scope, subjectType, subjectId, actorId, since, until);
            return Results.Ok(events.Select(e => new AuditEventDto(
                e.Id, e.OccurredAt, e.ActorType, e.ActorId, e.Action,
                e.SubjectType, e.SubjectId, e.BeforeJson, e.AfterJson, e.Origin)));
        })
            .Produces<IEnumerable<AuditEventDto>>()
            .Produces(StatusCodes.Status403Forbidden);
    }

    private static async Task<bool> CanReadAuditAsync(AccessScope scope, TeamRepository teams)
    {
        if (scope.IsSystem) return true;
        if (string.IsNullOrEmpty(scope.PrincipalId)) return false;

        foreach (var teamId in scope.TeamIds)
        {
            var membership = await teams.GetMemberAsync(scope, teamId, scope.PrincipalId);
            if (TeamRoles.CanAdminister(membership?.Role)) return true;
        }
        return false;
    }
}
