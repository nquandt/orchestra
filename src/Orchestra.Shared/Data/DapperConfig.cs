using System.Data;
using Dapper;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Data;

/// <summary>
/// Dapper type handler that maps string DB values to C# enums (case-insensitive).
/// </summary>
public class StringEnumTypeHandler<T> : SqlMapper.TypeHandler<T> where T : struct, Enum
{
    public override T Parse(object value) =>
        Enum.Parse<T>(value?.ToString() ?? string.Empty, ignoreCase: true);

    public override void SetValue(IDbDataParameter parameter, T value) =>
        parameter.Value = value.ToString();
}

/// <summary>
/// Extension methods to register Orchestra's shared data services.
/// </summary>
public static class DataServiceExtensions
{
    private static bool _handlersRegistered;

    public static void RegisterDapperTypeHandlers()
    {
        if (_handlersRegistered) return;
        _handlersRegistered = true;
        SqlMapper.AddTypeHandler(new StringEnumTypeHandler<JobStatus>());
        SqlMapper.AddTypeHandler(new StringEnumTypeHandler<Orchestra.Shared.Models.TaskStatus>());
    }
}
