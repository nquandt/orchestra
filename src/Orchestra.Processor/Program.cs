using Azure.Identity;
using Azure.Messaging.ServiceBus;
using Orchestra.Data;
using Orchestra.Orchestration.Messaging;
using Orchestra.Orchestration.Services;
using Orchestra.Processor.Handlers;

var builder = Host.CreateApplicationBuilder(args);

// Azure Key Vault (git credentials for auto PR creation)
var kvUri = builder.Configuration.GetConnectionString("keyvault")
    ?? builder.Configuration["KeyVault:Uri"]
    ?? Environment.GetEnvironmentVariable("KEYVAULT_URI");
if (!string.IsNullOrEmpty(kvUri))
    builder.Configuration.AddAzureKeyVault(new Uri(kvUri), new DefaultAzureCredential());

builder.AddServiceDefaults();

// Map FOUNDRY_* environment variables to config (FOUNDRY_RESOURCE_ID → Foundry:ResourceId, etc.)
foreach (var kvp in Environment.GetEnvironmentVariables().Cast<System.Collections.DictionaryEntry>())
{
    var key = kvp.Key as string;
    var val = kvp.Value as string;
    if (!string.IsNullOrEmpty(key) && !string.IsNullOrEmpty(val) && key.StartsWith("FOUNDRY_"))
    {
        var configKey = "Foundry:" + string.Join("", key[8..].Split('_').Select(s =>
            char.ToUpper(s[0]) + s[1..].ToLower()));
        builder.Configuration[configKey] = val;
    }
}

// Increase log verbosity for diagnostics
builder.Logging.SetMinimumLevel(LogLevel.Debug);

// Database: SQL Server required (Aspire Docker container locally, connection string in Azure)
var connStr = DatabaseConnection.RequireConnectionString(builder.Configuration);

DataServiceExtensions.RegisterDapperTypeHandlers();
builder.Services.AddSingleton<IDbConnectionFactory>(new DbConnectionFactory(connStr));
builder.Services.AddScoped<JobRepository>();
builder.Services.AddScoped<JobEventRepository>();
builder.Services.AddScoped<TaskRepository>();
builder.Services.AddScoped<ProjectRepository>();
builder.Services.AddScoped<RepoRepository>();
builder.Services.AddScoped<JobSummarizer>();
builder.Services.AddScoped<AiSummaryGenerator>();
builder.Services.AddSingleton<CredentialService>();
builder.Services.AddHttpClient();
builder.Services.AddSingleton<RepoBranchResolver>();
builder.Services.AddScoped<JobProjectService>();
builder.Services.AddSingleton<PullRequestService>();
builder.Services.AddSingleton(sp => new JobEventPublisher(sp.GetRequiredService<ServiceBusClient>()));
builder.Services.AddSingleton<FailureFollowUpService>();
builder.Services.AddSingleton<ReviewFollowUpService>();
builder.Services.AddSingleton<PrEventHandler>();
builder.Services.AddSingleton<JobPullRequestService>();

// Event-driven scheduler (task.schedule messages; see spec/tasks.md)
var schedulerOptions = new SchedulerOptions();
builder.Configuration.GetSection("Scheduler").Bind(schedulerOptions);
builder.Services.AddSingleton(schedulerOptions);
// Agent governance (phase 4). The Processor provisions jobs through the same JobProvisioner as the
// API, so it mints job-bound tokens too and needs the same dependencies — without these, the first
// scheduled job fails at DI resolution rather than at build time.
builder.Services.AddScoped<AgentIdentityRepository>();
// Required by PrEventHandler, JobProvisioner, and TaskSchedulerService: a Service Bus message carries
// an id, and the tenant must be resolved before any scoped read. Singleton so it can be injected into
// the singleton handlers above.
builder.Services.AddSingleton<ISystemScopeFactory, SystemScopeFactory>();

var jobTokenOptions = JobTokenOptions.FromConfiguration(builder.Configuration);
if (!jobTokenOptions.IsConfigured && !string.IsNullOrEmpty(kvUri))
{
    // The Processor provisions most jobs, so a missing key here means most sandboxes start with no
    // API credential. Same fail-fast posture as the API rather than a warning nobody reads.
    throw new InvalidOperationException(
        "Job token signing key required. Agents authenticate with job-bound tokens signed by this key; " +
        "without it no sandbox receives an API credential. Create it with: ./deploy.sh --job-token-key. " +
        "Rotating an existing key invalidates every unexpired agent token.");
}
builder.Services.AddSingleton(jobTokenOptions);
builder.Services.AddSingleton<JobTokenService>();
builder.Services.AddScoped<JobCapabilityResolver>();

builder.Services.AddScoped<JobProvisioner>();
builder.Services.AddScoped<TaskSchedulerService>();

// Service Bus
var sbConn = builder.Configuration.GetConnectionString("messaging");
var logger = LoggerFactory.Create(b => b.AddConsole().SetMinimumLevel(LogLevel.Debug)).CreateLogger("Startup");
logger.LogInformation("Processor starting. SB connection present: {HasSb}, SQL: {HasSql}",
    !string.IsNullOrEmpty(sbConn), !string.IsNullOrEmpty(connStr));
logger.LogDebug("SB endpoint: {Endpoint}", sbConn?.Split(';')[0] ?? "none");
logger.LogDebug("SQL host: {Host}", connStr.Split(';').FirstOrDefault(s => s.StartsWith("Server=")) ?? connStr[..Math.Min(50, connStr.Length)]);

if (!string.IsNullOrEmpty(sbConn))
{
    builder.AddAzureServiceBusClient("messaging");
    builder.Services.AddHostedService<JobEventProcessor>();
}

if (builder.Configuration["Sandbox:Provider"] == "aca" ||
    (!string.IsNullOrEmpty(builder.Configuration["Sandbox:Group"]) &&
     builder.Configuration["Sandbox:Provider"] != "docker"))
    builder.Services.AddSingleton<ISandboxService, AcaSandboxService>();
else
    builder.Services.AddSingleton<ISandboxService, DockerSandboxService>();

var host = builder.Build();
host.Run();
