var builder = DistributedApplication.CreateBuilder(args);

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
    .WithEnvironment("Sandbox__Group", "orchestra-sandbox-group")
    .WithEnvironment("Sandbox__ResourceGroup", "rg-orchestra-v2")
    .WithEnvironment("Sandbox__SubscriptionId", "32eb45e9-dda3-45f8-9574-c6f85cafee1a")
    .WithEnvironment("Sandbox__Region", "centralus")
    // ACA CLI env vars — picked up automatically by every aca command
    .WithEnvironment("ACA_SUBSCRIPTION", "32eb45e9-dda3-45f8-9574-c6f85cafee1a")
    .WithEnvironment("ACA_RESOURCE_GROUP", "rg-orchestra-v2")
    .WithEnvironment("ACA_SANDBOX_GROUP", "orchestra-sandbox-group")
    .WithEnvironment("ACA_REGION", "centralus")
    // ACA_SANDBOX_MANAGED_IDENTITY set to AZURE_CLIENT_ID at runtime via entrypoint.sh
    .WithEnvironment("Sandbox__WorkerMiClientId", "5c7707a3-b0ad-4afc-b035-e8d1acd9eb82")
    // Entra ID auth — values also stored in Key Vault (AzureAd--TenantId, AzureAd--ClientId)
    .WithEnvironment("AzureAd__TenantId", "324f02a1-b901-46ec-867e-a62e49604dbb")
    .WithEnvironment("AzureAd__ClientId", "74c31f09-333d-408c-b53e-fc0cb2f4efca")
    // WorkerDiskId is auto-discovered from sandbox group disk images (label: name=orchestra-worker)
    .WithEnvironment("Foundry__ResourceId", "orchestra-project")
    .WithEnvironment("Foundry__ProjectId", "orchestra-project")
    .WithEnvironment("Orchestra__ApiUrl", "https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io")
    .WithEnvironment("Orchestra__PublicUrl", "https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io")
    .WithEnvironment("Orchestra__WorkerTimeoutMs", "3600000")
    .WithEnvironment("Orchestra__PromptTimeoutMs", "2700000")
    .WithExternalHttpEndpoints();

var processor = builder.AddProject<Projects.Orchestra_Processor>("processor")
    .WithReference(sql)
    .WithReference(messaging)
    .WithReference(keyVault)
    .WaitFor(sql)
    .WithEnvironment("Sandbox__Provider", "aca")
    .WithEnvironment("Sandbox__Group", "orchestra-sandbox-group")
    .WithEnvironment("Sandbox__ResourceGroup", "rg-orchestra-v2")
    .WithEnvironment("Sandbox__SubscriptionId", "32eb45e9-dda3-45f8-9574-c6f85cafee1a")
    .WithEnvironment("Sandbox__Region", "centralus")
    .WithEnvironment("ACA_SUBSCRIPTION", "32eb45e9-dda3-45f8-9574-c6f85cafee1a")
    .WithEnvironment("ACA_RESOURCE_GROUP", "rg-orchestra-v2")
    .WithEnvironment("ACA_SANDBOX_GROUP", "orchestra-sandbox-group")
    .WithEnvironment("ACA_REGION", "centralus")
    .WithEnvironment("Orchestra__ApiUrl", "https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io")
    .WithEnvironment("Orchestra__PublicUrl", "https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io");

builder.Build().Run();
