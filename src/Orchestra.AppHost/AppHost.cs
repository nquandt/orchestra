var builder = DistributedApplication.CreateBuilder(args);

// --- Infrastructure ---

// Database: SQL Server locally, Azure SQL in cloud
var sql = builder.AddAzureSqlServer("sql")
    .RunAsContainer()
    .AddDatabase("orchestradb");

// Service Bus: emulator locally, Azure Service Bus in cloud
var messaging = builder.AddAzureServiceBus("messaging")
    .RunAsEmulator();
messaging.AddServiceBusQueue("job-events");
messaging.AddServiceBusQueue("task-events");

// Storage: for session artifacts
var storage = builder.AddAzureStorage("storage")
    .RunAsEmulator()
    .AddBlobs("sessions");

// --- Services ---

var api = builder.AddProject<Projects.Orchestra_Api>("api")
    .WithReference(sql)
    .WithReference(messaging)
    .WithReference(storage)
    .WaitFor(sql)
    .WithExternalHttpEndpoints();

var processor = builder.AddProject<Projects.Orchestra_Processor>("processor")
    .WithReference(sql)
    .WithReference(messaging)
    .WaitFor(sql);

builder.Build().Run();
