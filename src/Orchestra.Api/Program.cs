using Azure.Identity;
using Azure.Messaging.ServiceBus;
using Orchestra.Api.Endpoints;
using Orchestra.Api.Identity;
using Orchestra.Api.Services;
using Orchestra.Api.Setup;
using Orchestra.Data;
using Orchestra.Orchestration.Messaging;
using Orchestra.Orchestration.Services;

var builder = WebApplication.CreateBuilder(args);

// Load .env from solution root (local dev only)
builder.LoadDotEnv();

// Azure Key Vault (all secrets become IConfiguration values)
// NOTE: the ADR-14 OpenAPI design-time doc generator loads this assembly in-process.
// If it can't reach Key Vault (e.g. no Azure DNS/network), the build fails.
// Detect that design-time environment and skip Key Vault registration.
var kvUri = builder.Configuration.GetConnectionString("keyvault")
    ?? builder.Configuration["KeyVault:Uri"]
    ?? Environment.GetEnvironmentVariable("KEYVAULT_URI");

// register KV after we compute isOpenApiDesignTimeBuild (below)
var shouldRegisterKeyVault = !string.IsNullOrEmpty(kvUri);

builder.AddServiceDefaults();

// Exception: the ADR-14 build-time OpenAPI document generator (Microsoft.Extensions.ApiDescription.Server)
// loads this assembly and constructs the host in-process to inspect endpoint metadata, but never calls
// app.Run() — so no real DB connection is ever opened. Detect that tool (it loads GetDocument.Insider
// into our AppDomain) and use a placeholder connection string instead of failing fast.
var isOpenApiDesignTimeBuild = AppDomain.CurrentDomain.GetAssemblies()
    .Any(a => a.GetName().Name == "GetDocument.Insider");

if (shouldRegisterKeyVault && !isOpenApiDesignTimeBuild)
    builder.Configuration.AddAzureKeyVault(new Uri(kvUri), new DefaultAzureCredential());

// --- Authentication & Authorization ---
// MUST come after Key Vault registration: the job-token signing key is a Key Vault secret, and
// AddOrchestraAuth reads it eagerly to configure the token validation scheme. Registering auth
// first would read the key before the vault was loaded, so every deployed environment would come
// up believing it had no signing key — minting no agent tokens, with nothing failing loudly.
builder.AddOrchestraAuth(isDeployedEnvironment: shouldRegisterKeyVault && !isOpenApiDesignTimeBuild);

var connStr = isOpenApiDesignTimeBuild
    ? "Server=.;Database=OrchestraDesignTime;Trusted_Connection=True;Encrypt=False;"
    : DatabaseConnection.RequireConnectionString(builder.Configuration);

DataServiceExtensions.RegisterDapperTypeHandlers();
builder.Services.AddSingleton<IDbConnectionFactory>(new DbConnectionFactory(connStr));
builder.Services.AddScoped<JobRepository>();
builder.Services.AddScoped<JobEventRepository>();
builder.Services.AddScoped<ProjectRepository>();
builder.Services.AddScoped<RepoRepository>();
builder.Services.AddScoped<TaskRepository>();
builder.Services.AddScoped<TenantRepository>();
builder.Services.AddScoped<PrincipalRepository>();
builder.Services.AddScoped<AuditRepository>();
builder.Services.AddScoped<AgentIdentityRepository>();
builder.Services.AddScoped<TeamRepository>();
builder.Services.AddScoped<UserPreferencesRepository>();
builder.Services.AddScoped<SessionShareRepository>();
builder.Services.AddScoped<ProjectGrantRepository>();
// Resolves an id to its tenant for background work that has no request (phase 5). Singleton because
// it depends only on the connection factory and holds no per-request state.
builder.Services.AddSingleton<ISystemScopeFactory, SystemScopeFactory>();
builder.Services.AddScoped<JobProjectService>();
builder.Services.AddScoped<JobSummarizer>();
builder.Services.AddScoped<AiSummaryGenerator>();

// Tenancy and identity resolution
builder.Services.AddHttpContextAccessor();
builder.Services.AddSingleton<ITenantIdentityResolver, EntraTenantIdentityResolver>();
builder.Services.AddScoped<ICurrentPrincipal, CurrentPrincipal>();

// Agent governance (phase 4). JobTokenOptions is registered by AddOrchestraAuth, which needs it to
// configure the job-token validation scheme.
builder.Services.AddScoped<IAgentJobContext, AgentJobContext>();
// The AccessScope for the current request — covers both human principals and agent job tokens.
// Registered after both of its dependencies, and scoped so it caches for the request lifetime.
builder.Services.AddScoped<IRequestScope, RequestScope>();
builder.Services.AddScoped<SessionAuthorization>();
builder.Services.AddSingleton<JobTokenService>();
builder.Services.AddScoped<JobCapabilityResolver>();
builder.Services.AddScoped<AgentIdentityReconciler>();
builder.Services.AddScoped<SpendLimitEnforcer>();

// Bind and configure TenancyOptions from Orchestra:Tenancy
builder.Services.Configure<TenancyOptions>(builder.Configuration.GetSection("Orchestra:Tenancy"));
var tenancyOptions = builder.Configuration.GetSection("Orchestra:Tenancy").Get<TenancyOptions>() ?? new TenancyOptions();
// Skip validation during ADR-14 design-time build (see isOpenApiDesignTimeBuild above)
if (!isOpenApiDesignTimeBuild)
{
    tenancyOptions.Validate(); // Fail fast on misconfiguration at startup
}
builder.Services.AddSingleton(tenancyOptions);

// Sandbox service
if (builder.Configuration["Sandbox:Provider"] == "aca" ||
    (!string.IsNullOrEmpty(builder.Configuration["Sandbox:Group"]) && builder.Configuration["Sandbox:Provider"] != "docker"))
    builder.Services.AddSingleton<ISandboxService, AcaSandboxService>();
else
    builder.Services.AddSingleton<ISandboxService, DockerSandboxService>();

// Service Bus — same Aspire client as Processor (supports connection string + MI formats).
// Skip during ADR-14 OpenAPI design-time build: GetDocument loads this host in-process to
// scan endpoints; worker sandboxes inherit SERVICE_BUS_CONNECTION from the environment, but
// the doc generator must not require a live Service Bus client (same pattern as Key Vault/SQL).
var sbConn = builder.Configuration.GetConnectionString("messaging")
    ?? builder.Configuration["SERVICE_BUS_CONNECTION"];
if (!string.IsNullOrWhiteSpace(sbConn) && !isOpenApiDesignTimeBuild)
    builder.AddAzureServiceBusClient("messaging");

builder.Services.AddSingleton<CredentialService>();
builder.Services.AddHttpClient();
builder.Services.AddSingleton<RepoBranchResolver>();
builder.Services.AddSingleton<PullRequestService>();
builder.Services.AddSingleton(sp => new JobEventPublisher(sp.GetService<ServiceBusClient>()));
builder.Services.AddSingleton<FailureFollowUpService>();
builder.Services.AddSingleton<ReviewFollowUpService>();
builder.Services.AddSingleton<PrEventHandler>();
// Scoped, not singleton: it consumes the scoped JobProjectService, and capturing that in a singleton
// is a captive dependency the Development-mode scope validator rejects outright (Production leaves the
// validator off, which is the only reason this ever started). In the API it is resolved exclusively
// from endpoints, so a scoped lifetime is what the usage already assumes.
// NOTE: Orchestra.Processor registers this as a singleton and holds it in JobEventProcessor, a
// singleton BackgroundService. That one is still a captive dependency and wants the service resolved
// from the per-message DI scope instead — see HANDOFF-access-control-phase6.md.
builder.Services.AddScoped<JobPullRequestService>();
builder.Services.AddSingleton<JobReconcileService>();
builder.Services.AddScoped<JobProvisioner>();
builder.Services.AddSingleton<JobProvisioningService>();

builder.Services.AddCors(o => o.AddDefaultPolicy(p =>
    p.AllowAnyOrigin().AllowAnyMethod().AllowAnyHeader()));

builder.Services.ConfigureHttpJsonOptions(o =>
    o.SerializerOptions.Converters.Add(new System.Text.Json.Serialization.JsonStringEnumConverter()));

// ADR-14: OpenAPI document (build-time generation via Microsoft.Extensions.ApiDescription.Server;
// this also exposes /openapi/v1.json at runtime in dev for interactive exploration).
builder.Services.AddOpenApi();

var app = builder.Build();

if (app.Environment.IsDevelopment())
    app.MapOpenApi();

app.MapDefaultEndpoints();
app.UseCors();
// Static files must be served BEFORE auth middleware
app.UseDefaultFiles();
// index.html must never be cached; everything else it references must be cached hard.
//
// Vite content-hashes every asset (index-NNjtvwNv.js), so those are immutable and safe to keep for
// a year. index.html is the file that *names* those hashes, so a stale copy pins a browser to an
// old bundle indefinitely — there is no expiry to wait out and no hash to bust. That is not
// hypothetical: a deployed SPA fix was live on the server and invisible in the browser, and looked
// for all the world like the fix not working.
var staticFileOptions = new StaticFileOptions
{
    OnPrepareResponse = ctx =>
    {
        var headers = ctx.Context.Response.Headers;
        var path = ctx.File.Name;
        if (path.Equals("index.html", StringComparison.OrdinalIgnoreCase))
        {
            headers.CacheControl = "no-cache, no-store, must-revalidate";
            headers.Pragma = "no-cache";
            headers.Expires = "0";
        }
        else if (ctx.Context.Request.Path.StartsWithSegments("/assets"))
        {
            headers.CacheControl = "public, max-age=31536000, immutable";
        }
    },
};
app.UseStaticFiles(staticFileOptions);

app.UseAuthentication();
app.UseAuthorization();

// Run DbUp migrations (skipped for the ADR-14 OpenAPI design-time build — see isOpenApiDesignTimeBuild above)
var startupLogger = app.Services.GetRequiredService<ILogger<Program>>();
if (!isOpenApiDesignTimeBuild)
{
    DatabaseMigrator.Migrate(connStr, startupLogger);
    startupLogger.LogInformation("Database migrations complete");
}
if (!isOpenApiDesignTimeBuild)
{
    var sbClient = app.Services.GetService<ServiceBusClient>();
    startupLogger.LogInformation(
        "Service Bus publisher {Status} (lazy PR refresh, steer/cancel)",
        sbClient is null ? "disabled" : "enabled");
}

AuthEndpoints.MapAuthAndHealth(app);
AuthEndpoints.MapModels(app);
JobEndpoints.Map(app);
SessionEndpoints.Map(app);
TaskEndpoints.Map(app);
ProjectEndpoints.Map(app);
RepoEndpoints.Map(app);
EventEndpoints.Map(app);
LogEndpoints.Map(app);
CredentialEndpoints.Map(app);
AgentEndpoints.Map(app);
TeamEndpoints.Map(app);
PreferencesEndpoints.Map(app);
AuditEndpoints.Map(app);

// --- SPA fallback (single registration — duplicate causes AmbiguousMatchException → 500) ---
app.MapFallbackToFile("index.html", staticFileOptions).AllowAnonymous();

// Explicit dashboard route aliases (prevents SPA 500s on direct deep-links)
app.MapFallback("/jobs/{*rest}", async (HttpContext ctx) =>
{
    ctx.Response.StatusCode = StatusCodes.Status200OK;
    ctx.Request.Path = "/index.html";
    await ctx.Response.SendFileAsync(Path.Combine(builder.Environment.ContentRootPath, "wwwroot", "index.html"));
}).AllowAnonymous();


app.Run();
