using Orchestra.Orchestration.Services;

namespace Orchestra.Api.Services;

/// <summary>
/// Fire-and-forget sandbox provisioning for jobs started from API endpoints.
/// The actual provisioning lives in <see cref="JobProvisioner"/> (Orchestration),
/// shared with the Processor's event-driven scheduler.
/// </summary>
public class JobProvisioningService
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<JobProvisioningService> _logger;

    public JobProvisioningService(IServiceScopeFactory scopeFactory, ILogger<JobProvisioningService> logger)
    {
        _scopeFactory = scopeFactory;
        _logger = logger;
    }

    public void StartProvisioning(string jobId)
    {
        _ = Task.Run(async () =>
        {
            try
            {
                using var scope = _scopeFactory.CreateScope();
                await scope.ServiceProvider.GetRequiredService<JobProvisioner>().ProvisionAsync(jobId);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Background provisioning crashed for job {JobId}", jobId);
            }
        });
    }
}
