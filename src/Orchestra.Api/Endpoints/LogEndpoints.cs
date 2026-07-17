using Orchestra.ServiceDefaults.Logging;

namespace Orchestra.Api.Endpoints;

/// <summary>Tail rolling container log files (see Orchestra:Logging options in ServiceDefaults).</summary>
public static class LogEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        app.MapGet("/api/logs/files", (ContainerLogReader logs) =>
        {
            return Results.Ok(new
            {
                directory = logs.LogDirectory,
                files = logs.ListFiles(),
            });
        });

        app.MapGet("/api/logs/tail", (ContainerLogReader logs, string? file, int lines = 200) =>
        {
            try
            {
                var tail = logs.Tail(file, lines);
                return Results.Ok(new
                {
                    directory = logs.LogDirectory,
                    file = tail.File,
                    lines = tail.Lines,
                    offsetBytes = tail.OffsetBytes,
                });
            }
            catch (FileNotFoundException ex)
            {
                return Results.NotFound(new { error = ex.Message });
            }
            catch (ArgumentException ex)
            {
                return Results.BadRequest(new { error = ex.Message });
            }
        });

        app.MapGet("/api/logs/stream", async (
            ContainerLogReader logs,
            HttpContext ctx,
            string? file,
            int lines = 100) =>
        {
            ctx.Response.ContentType = "text/event-stream";
            ctx.Response.Headers.CacheControl = "no-cache";
            ctx.Response.Headers.Connection = "keep-alive";

            try
            {
                await logs.StreamTailAsync(
                    file,
                    lines,
                    async line =>
                    {
                        await ctx.Response.WriteAsync($"data: {System.Text.Json.JsonSerializer.Serialize(new { line })}\n\n", ctx.RequestAborted);
                        await ctx.Response.Body.FlushAsync(ctx.RequestAborted);
                    },
                    ctx.RequestAborted);
            }
            catch (FileNotFoundException ex)
            {
                await ctx.Response.WriteAsync($"event: error\ndata: {System.Text.Json.JsonSerializer.Serialize(new { error = ex.Message })}\n\n");
            }
            catch (OperationCanceledException)
            {
                // Client disconnected.
            }
        });
    }
}
