using System.Text.Json;
using Azure.Messaging.ServiceBus;

namespace Orchestra.Orchestration.Messaging;

/// <summary>
/// Publishes internal events to the job-events Service Bus queue.
/// Used by the API (lazy PR refresh) and Processor (follow-up checks).
/// </summary>
public class JobEventPublisher
{
    private readonly ServiceBusClient? _client;

    public JobEventPublisher(ServiceBusClient? client) => _client = client;

    public bool IsConfigured => _client is not null;

    public async Task PublishAsync(
        string jobId,
        string eventType,
        object? data = null,
        CancellationToken ct = default,
        TimeSpan? delay = null)
    {
        if (_client is null) return;

        var payload = new JobEventMessage
        {
            JobId = jobId,
            EventType = eventType,
            Data = JsonSerializer.Serialize(data ?? new { }),
        };

        await using var sender = _client.CreateSender("job-events");
        var json = JsonSerializer.Serialize(payload);
        var message = new ServiceBusMessage(json)
        {
            ApplicationProperties =
            {
                ["jobId"] = jobId,
                ["eventType"] = eventType,
            },
        };
        if (delay is { } d && d > TimeSpan.Zero)
            message.ScheduledEnqueueTime = DateTimeOffset.UtcNow.Add(d);
        await sender.SendMessageAsync(message, ct);
    }

    /// <summary>
    /// Asks the scheduler (Processor) to evaluate a Ready task for provisioning.
    /// The message rides the job-events queue so the existing KEDA rule wakes a
    /// scaled-to-zero Processor. <paramref name="approved"/> marks an explicit human
    /// approval, which overrides the auto-continue mode gate.
    /// </summary>
    public Task PublishTaskScheduleAsync(
        string taskId,
        string reason,
        bool approved = false,
        int attempt = 0,
        TimeSpan? delay = null,
        CancellationToken ct = default) =>
        PublishAsync(string.Empty, "task.schedule",
            new { taskId, reason, approved, attempt }, ct, delay);
}
