using Orchestra.Data;
using Orchestra.Domain.Models;

namespace Orchestra.Api.Endpoints;

/// <summary>Global events feed (list + SSE stream) extracted verbatim from Program.cs (ADR-13 part 2).</summary>
public static class EventEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        // --- Global Events Feed ---
        app.MapGet("/api/events", async (
            JobEventRepository events,
            string? jobId,
            string? eventType,
            DateTime? since,
            int limit = 100) =>
        {
            var result = await events.GetRecentAsync(jobId, eventType, since, Math.Min(limit, 500));
            return Results.Ok(result);
        })
            .Produces<IEnumerable<JobEvent>>();

        app.MapGet("/api/events/stream", async (JobEventRepository events, HttpContext ctx) =>
        {
            ctx.Response.ContentType = "text/event-stream";
            ctx.Response.Headers.CacheControl = "no-cache";
            ctx.Response.Headers.Connection = "keep-alive";
            var ct = ctx.RequestAborted;
            var lastSeen = DateTime.UtcNow.AddSeconds(-1);
            try
            {
                while (!ct.IsCancellationRequested)
                {
                    await Task.Delay(500, ct);
                    var newEvts = await events.GetRecentAsync(null, null, lastSeen, 50);
                    foreach (var evt in newEvts.OrderBy(e => e.CreatedAt))
                    {
                        await ctx.Response.WriteAsync(
                            $"data: {System.Text.Json.JsonSerializer.Serialize(evt)}\n\n", ct);
                        await ctx.Response.Body.FlushAsync(ct);
                        if (evt.CreatedAt > lastSeen) lastSeen = evt.CreatedAt;
                    }
                }
            }
            catch (OperationCanceledException) { }
        });
    }
}
