using Microsoft.EntityFrameworkCore;
using Orchestra.Shared.Data;

var builder = Host.CreateApplicationBuilder(args);

builder.AddServiceDefaults();

// SQLite for local dev
var dbPath = Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "orchestra.db");
builder.Services.AddDbContext<OrchestraDb>(o => o.UseSqlite($"Data Source={dbPath}"));

var host = builder.Build();
host.Run();
