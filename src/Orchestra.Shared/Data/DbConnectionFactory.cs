using System.Data;
using Microsoft.Data.Sqlite;
using Microsoft.Data.SqlClient;

namespace Orchestra.Shared.Data;

public interface IDbConnectionFactory
{
    IDbConnection CreateConnection();
    bool IsSqlite { get; }
    string ConnectionString { get; }
}

public class DbConnectionFactory : IDbConnectionFactory
{
    public string ConnectionString { get; }
    public bool IsSqlite { get; }

    public DbConnectionFactory(string connectionString)
    {
        ConnectionString = connectionString;
        IsSqlite = connectionString.StartsWith("Data Source=", StringComparison.OrdinalIgnoreCase)
            || connectionString.Contains(".db", StringComparison.OrdinalIgnoreCase)
            || connectionString.StartsWith("URI=", StringComparison.OrdinalIgnoreCase);
    }

    public IDbConnection CreateConnection()
    {
        if (IsSqlite)
            return new SqliteConnection(ConnectionString);
        return new SqlConnection(ConnectionString);
    }
}
