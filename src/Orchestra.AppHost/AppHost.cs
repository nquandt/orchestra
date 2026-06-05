var builder = DistributedApplication.CreateBuilder(args);

// --- Services ---

var api = builder.AddProject<Projects.Orchestra_Api>("api")
    .WithExternalHttpEndpoints();

var processor = builder.AddProject<Projects.Orchestra_Processor>("processor");

builder.Build().Run();
