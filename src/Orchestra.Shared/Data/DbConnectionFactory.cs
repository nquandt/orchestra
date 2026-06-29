using System.Data;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Configuration;

namespace Orchestra.Shared.Data;

public interface IDbConnectionFactory
{
    IDbConnection CreateConnection();
    string ConnectionString { get; }
}

public class DbConnectionFactory : IDbConnectionFactory
{
    public string ConnectionString { get; }

    public DbConnectionFactory(string connectionString)
    {
        if (string.IsNullOrWhiteSpace(connectionString))
            throw new ArgumentException("SQL Server connection string is required.", nameof(connectionString));
        ConnectionString = connectionString;
    }

    public IDbConnection CreateConnection() => new SqlConnection(ConnectionString);
}

public static class DatabaseConnection
{
    /// <summary>
    /// Resolves the SQL Server connection string from Aspire (orchestradb-v2).
    /// </summary>
    public static string RequireConnectionString(IConfiguration configuration)
    {
        var conn = configuration.GetConnectionString("orchestradb-v2");
        if (string.IsNullOrWhiteSpace(conn))
        {
            throw new InvalidOperationException(
                "SQL Server connection string required. Set ConnectionStrings:orchestradb-v2 " +
                "(Aspire AppHost with Docker SQL Server locally, or Azure SQL connection string in cloud).");
        }
        return conn;
    }
}
