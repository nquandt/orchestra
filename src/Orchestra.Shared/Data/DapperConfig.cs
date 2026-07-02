namespace Orchestra.Shared.Data;

/// <summary>
/// Extension methods to register Orchestra's shared data services.
/// Status fields are plain strings in SQL — no enum type handlers.
/// </summary>
public static class DataServiceExtensions
{
    private static bool _handlersRegistered;

    public static void RegisterDapperTypeHandlers()
    {
        if (_handlersRegistered) return;
        _handlersRegistered = true;
    }
}
