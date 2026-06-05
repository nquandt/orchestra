using Microsoft.EntityFrameworkCore;
using Orchestra.Shared.Data;

var builder = Host.CreateApplicationBuilder(args);

builder.AddServiceDefaults();

// Database: use Azure SQL if connection string is available, otherwise SQLite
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

var host = builder.Build();
host.Run();
