using Orchestra.Api.Identity;
using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Api.Endpoints;

/// <summary>
/// Teams and team membership (spec/openspecs/access-control.md, "Permission rules").
///
/// <para>Membership is what most reads resolve through, so this is the surface that makes the rest of
/// phase 6 usable: without a way to put someone on a team, every principal sees only what they created
/// and the model is technically correct and practically useless.</para>
///
/// <para><b>There is no platform administrator</b> (ADR-16 decision 15), so team administration is
/// bounded by team roles alone. That is also why removing the last owner is refused: nobody could
/// repair it afterwards.</para>
/// </summary>
public static class TeamEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        app.MapGet("/api/teams", async (TeamRepository teams, IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            var list = await teams.ListAsync(scope);
            return Results.Ok(list.Select(t => new TeamDto(t.Id, t.Name, t.Slug, t.CreatedAt)));
        })
            .Produces<IEnumerable<TeamDto>>();

        app.MapPost("/api/teams", async (
            CreateTeamRequest req,
            TeamRepository teams,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();
            if (string.IsNullOrWhiteSpace(scope.PrincipalId))
                return Results.BadRequest(new ErrorResponse("Only a principal can create a team."));

            if (string.IsNullOrWhiteSpace(req.Name))
                return Results.BadRequest(new ErrorResponse("name is required"));

            var slug = Slugify(req.Slug ?? req.Name);
            if (slug.Length == 0)
                return Results.BadRequest(new ErrorResponse("slug must contain at least one alphanumeric character"));

            // Uniqueness is per tenant, never global — checked against the tenant's teams rather than
            // the caller's, or two members of one tenant could each create 'platform'.
            if (await teams.GetBySlugAsync(scope, slug) is not null)
                return Results.Conflict(new ErrorResponse($"A team with slug '{slug}' already exists in this tenant."));

            var team = new Team { Name = req.Name.Trim(), Slug = slug };
            await teams.CreateAsync(scope, team);

            // The creator becomes owner in the same call. A team with no owner is unadministrable and
            // there is no platform role to rescue it, so this is not a convenience.
            await teams.AddMemberAsync(scope, team.Id, scope.PrincipalId, TeamRoles.Owner);

            return Results.Created($"/api/teams/{team.Id}", new TeamDto(team.Id, team.Name, team.Slug, team.CreatedAt));
        })
            .Produces<TeamDto>(StatusCodes.Status201Created)
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces<ErrorResponse>(StatusCodes.Status409Conflict);

        app.MapGet("/api/teams/{id}/members", async (
            string id,
            TeamRepository teams,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            // Readable when the caller is a member — GetByIdAsync applies that rule, so a team the
            // caller is not on is a 404 rather than an empty list.
            if (await teams.GetByIdAsync(scope, id) is null) return Results.NotFound();

            var members = await teams.ListMembersAsync(scope, id);
            return Results.Ok(members.Select(m =>
                new TeamMemberDto(m.PrincipalId, m.Role, m.CreatedAt, m.DisplayName, m.Kind, m.Email)));
        })
            .Produces<IEnumerable<TeamMemberDto>>()
            .Produces(StatusCodes.Status404NotFound);

        app.MapPost("/api/teams/{id}/members", async (
            string id,
            AddTeamMemberRequest req,
            TeamRepository teams,
            PrincipalRepository principals,
            AuditRepository audit,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (await teams.GetByIdAsync(scope, id) is null) return Results.NotFound();
            if (await RequireAdminAsync(scope, id, teams) is { } denied) return denied;

            var role = TeamRoles.Normalize(req.Role);
            if (role is null)
                return Results.BadRequest(new ErrorResponse($"role must be one of: {string.Join(", ", TeamRoles.All)}"));
            if (string.IsNullOrWhiteSpace(req.PrincipalId))
                return Results.BadRequest(new ErrorResponse("principalId is required"));
            // Kept, rather than discarded after the null check: the response has to name the person,
            // and this is the row that has the name.
            var principal = await principals.GetByIdAsync(scope.TenantId, req.PrincipalId);
            if (principal is null)
                return Results.BadRequest(new ErrorResponse($"Unknown principal '{req.PrincipalId}' in this tenant."));

            var before = await teams.GetMemberAsync(scope, id, req.PrincipalId);
            await teams.AddMemberAsync(scope, id, req.PrincipalId, role);

            await audit.AppendAsync(scope, new AuditEvent
            {
                ActorType = ActorTypes.User,
                ActorId = scope.PrincipalId,
                Action = before is null ? AuditActions.TeamMembershipAdded : AuditActions.TeamMembershipRoleChanged,
                SubjectType = AuditSubjectTypes.TeamMembership,
                SubjectId = $"{id}:{req.PrincipalId}",
                BeforeJson = before is null ? null : $"{{\"role\":\"{before.Role}\"}}",
                AfterJson = $"{{\"role\":\"{role}\"}}",
                Origin = Origins.Api,
            });

            // Email is omitted rather than looked up: it lives in Users, this response is an
            // acknowledgement of a write, and the member list is the read path that renders people.
            return Results.Ok(new TeamMemberDto(
                req.PrincipalId, role, before?.CreatedAt ?? DateTime.UtcNow,
                principal.DisplayName, principal.Kind, Email: null));
        })
            .Produces<TeamMemberDto>()
            .Produces<ErrorResponse>(StatusCodes.Status400BadRequest)
            .Produces(StatusCodes.Status403Forbidden)
            .Produces(StatusCodes.Status404NotFound);

        app.MapDelete("/api/teams/{id}/members/{principalId}", async (
            string id,
            string principalId,
            TeamRepository teams,
            AuditRepository audit,
            IRequestScope scopes) =>
        {
            var scope = await scopes.GetAsync();
            if (scope is null) return Results.Unauthorized();

            if (await teams.GetByIdAsync(scope, id) is null) return Results.NotFound();
            if (await RequireAdminAsync(scope, id, teams) is { } denied) return denied;

            var existing = await teams.GetMemberAsync(scope, id, principalId);
            if (existing is null) return Results.NotFound();

            // Refusing to remove the last owner is not paternalism: nothing above a team can restore
            // one, so the alternative is a team that is permanently unadministrable.
            if (string.Equals(existing.Role, TeamRoles.Owner, StringComparison.OrdinalIgnoreCase)
                && await teams.CountOwnersAsync(scope, id) <= 1)
            {
                return Results.Json(
                    new ErrorResponse("This is the team's last owner. Promote another member to owner first — no platform role can restore one."),
                    statusCode: StatusCodes.Status409Conflict);
            }

            await teams.RemoveMemberAsync(scope, id, principalId);

            await audit.AppendAsync(scope, new AuditEvent
            {
                ActorType = ActorTypes.User,
                ActorId = scope.PrincipalId,
                Action = AuditActions.TeamMembershipRemoved,
                SubjectType = AuditSubjectTypes.TeamMembership,
                SubjectId = $"{id}:{principalId}",
                BeforeJson = $"{{\"role\":\"{existing.Role}\"}}",
                Origin = Origins.Api,
            });

            return Results.NoContent();
        })
            .Produces(StatusCodes.Status204NoContent)
            .Produces<ErrorResponse>(StatusCodes.Status409Conflict)
            .Produces(StatusCodes.Status403Forbidden)
            .Produces(StatusCodes.Status404NotFound);
    }

    /// <summary>
    /// 403 unless the caller is an owner or admin of the team. Called only after readability has
    /// already produced a 404 for non-members, so reaching here means the caller can see the team and
    /// is owed a truthful refusal.
    /// </summary>
    private static async Task<IResult?> RequireAdminAsync(AccessScope scope, string teamId, TeamRepository teams)
    {
        if (scope.IsSystem) return null;

        var membership = string.IsNullOrEmpty(scope.PrincipalId)
            ? null
            : await teams.GetMemberAsync(scope, teamId, scope.PrincipalId);

        return TeamRoles.CanAdminister(membership?.Role)
            ? null
            : Results.Json(
                new ErrorResponse("Managing team membership requires the 'owner' or 'admin' role in this team."),
                statusCode: StatusCodes.Status403Forbidden);
    }

    /// <summary>Lowercase, alphanumeric-and-hyphen. Matches the tenant/project slug conventions.</summary>
    private static string Slugify(string input)
    {
        var chars = input.Trim().ToLowerInvariant()
            .Select(c => char.IsLetterOrDigit(c) ? c : '-')
            .ToArray();
        return string.Join('-', new string(chars).Split('-', StringSplitOptions.RemoveEmptyEntries));
    }
}
