var builder = DistributedApplication.CreateBuilder(args);

static string Env(string key, string defaultValue = "") =>
    Environment.GetEnvironmentVariable(key) ?? defaultValue;

var sandboxGroup = Env("ORCHESTRA_SANDBOX_GROUP", "orchestra-sandbox-group");
var sandboxRg = Env("ORCHESTRA_AZURE_RESOURCE_GROUP");
var sandboxSub = Env("ORCHESTRA_AZURE_SUBSCRIPTION_ID");
var sandboxRegion = Env("ORCHESTRA_AZURE_LOCATION", "centralus");
var apiUrl = Env("ORCHESTRA_API_URL", "http://localhost:5013");
var foundryResource = Env("ORCHESTRA_FOUNDRY_RESOURCE", "orchestra-project");
var foundryProject = Env("ORCHESTRA_FOUNDRY_PROJECT", foundryResource);
var entraTenant = Env("ORCHESTRA_ENTRA_TENANT_ID");
var entraClient = Env("ORCHESTRA_ENTRA_APP_CLIENT_ID");
var workerMiClientId = Env("ORCHESTRA_SANDBOX_WORKER_MI_CLIENT_ID");

// --- Infrastructure ---

// Database: SQL Server locally, Azure SQL in cloud
var sql = builder.AddAzureSqlServer("sql")
    .RunAsContainer()
    .AddDatabase("orchestradb-v2");

// Service Bus: emulator locally, Azure Service Bus in cloud
var messaging = builder.AddAzureServiceBus("messaging")
    .RunAsEmulator();
messaging.AddServiceBusQueue("job-events");
messaging.AddServiceBusQueue("task-events");
messaging.AddServiceBusQueue("job-commands");

// Storage: for session artifacts
var storage = builder.AddAzureStorage("storage")
    .RunAsEmulator()
    .AddBlobs("sessions");

// Key Vault: for git credentials
var keyVault = builder.AddAzureKeyVault("keyvault");

// --- Services ---

// API: custom Dockerfile with aca CLI
var api = builder.AddProject<Projects.Orchestra_Api>("api")
    .WithReference(sql)
    .WithReference(messaging)
    .WithReference(storage)
    .WithReference(keyVault)
    .WaitFor(sql)
    .WithEnvironment("Sandbox__Provider", "aca")
    .WithEnvironment("Sandbox__Group", sandboxGroup)
    .WithEnvironment("Sandbox__ResourceGroup", sandboxRg)
    .WithEnvironment("Sandbox__SubscriptionId", sandboxSub)
    .WithEnvironment("Sandbox__Region", sandboxRegion)
    // ACA CLI env vars — picked up automatically by every aca command
    .WithEnvironment("ACA_SUBSCRIPTION", sandboxSub)
    .WithEnvironment("ACA_RESOURCE_GROUP", sandboxRg)
    .WithEnvironment("ACA_SANDBOX_GROUP", sandboxGroup)
    .WithEnvironment("ACA_REGION", sandboxRegion)
    // ACA_SANDBOX_MANAGED_IDENTITY set to AZURE_CLIENT_ID at runtime via entrypoint.sh
    .WithEnvironment("Sandbox__WorkerMiClientId", workerMiClientId)
    // Entra ID auth — values also stored in Key Vault (AzureAd--TenantId, AzureAd--ClientId)
    .WithEnvironment("AzureAd__TenantId", entraTenant)
    .WithEnvironment("AzureAd__ClientId", entraClient)
    // WorkerDiskId is auto-discovered from sandbox group disk images (label: name=orchestra-worker)
    .WithEnvironment("Foundry__ResourceId", foundryResource)
    .WithEnvironment("Foundry__ProjectId", foundryProject)
    .WithEnvironment("Orchestra__ApiUrl", apiUrl)
    .WithEnvironment("Orchestra__PublicUrl", apiUrl)
    .WithEnvironment("Orchestra__WorkerTimeoutMs", "3600000")
    .WithEnvironment("Orchestra__PromptTimeoutMs", "2700000")
    .WithExternalHttpEndpoints();

var processor = builder.AddProject<Projects.Orchestra_Processor>("processor")
    .WithReference(sql)
    .WithReference(messaging)
    .WithReference(keyVault)
    .WaitFor(sql)
    .WithEnvironment("Sandbox__Provider", "aca")
    .WithEnvironment("Sandbox__Group", sandboxGroup)
    .WithEnvironment("Sandbox__ResourceGroup", sandboxRg)
    .WithEnvironment("Sandbox__SubscriptionId", sandboxSub)
    .WithEnvironment("Sandbox__Region", sandboxRegion)
    .WithEnvironment("ACA_SUBSCRIPTION", sandboxSub)
    .WithEnvironment("ACA_RESOURCE_GROUP", sandboxRg)
    .WithEnvironment("ACA_SANDBOX_GROUP", sandboxGroup)
    .WithEnvironment("ACA_REGION", sandboxRegion)
    .WithEnvironment("Orchestra__ApiUrl", apiUrl)
    .WithEnvironment("Orchestra__PublicUrl", apiUrl);

builder.Build().Run();
