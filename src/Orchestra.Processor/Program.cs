using System.Text.Json;
using Azure.Messaging.ServiceBus;
using Microsoft.EntityFrameworkCore;
using Orchestra.Shared.Data;
using Orchestra.Shared.Models;

var builder = Host.CreateApplicationBuilder(args);

builder.AddServiceDefaults();

// Database
var sqlConn = builder.Configuration.GetConnectionString("orchestradb");
if (!string.IsNullOrEmpty(sqlConn))
{
    builder.AddSqlServerDbContext<OrchestraDb>("orchestradb");
}
else
{
    var dbPath = Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "orchestra.db");
    builder.Services.AddDbContext<OrchestraDb>(o => o.UseSqlite($"Data Source={dbPath}"));
}

// Service Bus
var sbConn = builder.Configuration.GetConnectionString("messaging");
if (!string.IsNullOrEmpty(sbConn))
{
    builder.AddAzureServiceBusClient("messaging");
    builder.Services.AddHostedService<JobEventProcessor>();
}
else
{
    var logger = LoggerFactory.Create(b => b.AddConsole()).CreateLogger("Startup");
    logger.LogWarning("Processor: No Service Bus connection string — job lifecycle processing disabled");
}

var host = builder.Build();
host.Run();


/// <summary>
/// Subscribes to the "job-events" Service Bus queue and handles job lifecycle:
/// - agent_end → mark Completed
/// - shim_event(pi_exit, code != 0) → mark Failed
/// Also deletes the sandbox container on completion.
/// </summary>
public class JobEventProcessor : BackgroundService
{
    private readonly ILogger<JobEventProcessor> _logger;
    private readonly ServiceBusClient _sbClient;
    private readonly IServiceScopeFactory _scopeFactory;

    public JobEventProcessor(
        ILogger<JobEventProcessor> logger,
        ServiceBusClient sbClient,
        IServiceScopeFactory scopeFactory)
    {
        _logger = logger;
        _sbClient = sbClient;
        _scopeFactory = scopeFactory;
    }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        _logger.LogInformation("JobEventProcessor starting");

        var receiver = _sbClient.CreateReceiver("job-events",
            new ServiceBusReceiverOptions { ReceiveMode = ServiceBusReceiveMode.PeekLock });

        while (!ct.IsCancellationRequested)
        {
            try
            {
                var messages = await receiver.ReceiveMessagesAsync(maxMessages: 10,
                    maxWaitTime: TimeSpan.FromSeconds(5), cancellationToken: ct);

                foreach (var msg in messages)
                {
                    try
                    {
                        await ProcessMessageAsync(msg, ct);
                        await receiver.CompleteMessageAsync(msg, ct);
                    }
                    catch (Exception ex)
                    {
                        _logger.LogError(ex, "Failed to process message {MessageId}", msg.MessageId);
                        await receiver.AbandonMessageAsync(msg, cancellationToken: ct);
                    }
                }
            }
            catch (OperationCanceledException) { break; }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error receiving from Service Bus");
                await Task.Delay(5000, ct);
            }
        }

        await receiver.DisposeAsync();
        _logger.LogInformation("JobEventProcessor stopped");
    }

    private async Task ProcessMessageAsync(ServiceBusReceivedMessage msg, CancellationToken ct)
    {
        using var doc = JsonDocument.Parse(msg.Body);
        var root = doc.RootElement;

        var jobId = root.GetProperty("jobId").GetString() ?? "";
        var eventType = root.GetProperty("eventType").GetString() ?? "";
        var data = root.GetProperty("data").GetString() ?? "{}";

        _logger.LogDebug("Processing event type={EventType} job={JobId}", eventType, jobId);

        // Only handle terminal events
        if (eventType != "agent_end" && eventType != "shim_event")
            return;

        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<OrchestraDb>();

        var job = await db.Jobs.FindAsync(new object[] { jobId }, ct);
        if (job is null)
        {
            _logger.LogWarning("Job {JobId} not found for event {EventType}", jobId, eventType);
            return;
        }

        // Skip if already terminal
        if (job.Status is JobStatus.Completed or JobStatus.Failed or JobStatus.Cancelled)
            return;

        if (eventType == "agent_end")
        {
            job.Status = JobStatus.Completed;
            job.CompletedAt = DateTime.UtcNow;
            _logger.LogInformation("Job {JobId} completed (agent_end)", jobId);
        }
        else if (eventType == "shim_event")
        {
            using var dataDoc = JsonDocument.Parse(data);
            var shimEvent = dataDoc.RootElement.TryGetProperty("event", out var evtProp)
                ? evtProp.GetString() : null;

            if (shimEvent == "pi_exit")
            {
                var code = dataDoc.RootElement.TryGetProperty("code", out var codeProp)
                    ? codeProp.GetInt32() : -1;

                job.Status = code == 0 ? JobStatus.Completed : JobStatus.Failed;
                job.ErrorMessage = code != 0 ? $"pi exited with code {code}" : null;
                job.CompletedAt = DateTime.UtcNow;
                _logger.LogInformation("Job {JobId} {Status} (pi_exit code={Code})", jobId, job.Status, code);
            }
        }

        await db.SaveChangesAsync(ct);
    }
}
