using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Orchestra.ServiceDefaults.Logging;

public static class LoggingExtensions
{
    /// <summary>
    /// Adds rolling file logging under <see cref="OrchestraLoggingOptions.Directory"/>.
    /// Console logging is unchanged; use both for ACA stdout and durable tail via API.
    /// </summary>
    public static IHostApplicationBuilder AddOrchestraRollingFileLogging(this IHostApplicationBuilder builder)
    {
        builder.Services.Configure<OrchestraLoggingOptions>(
            builder.Configuration.GetSection(OrchestraLoggingOptions.SectionName));

        var serviceName = builder.Configuration[$"{OrchestraLoggingOptions.SectionName}:ServiceName"]
            ?? builder.Environment.ApplicationName
            ?? "orchestra";
        builder.Services.PostConfigure<OrchestraLoggingOptions>(o =>
        {
            if (string.IsNullOrWhiteSpace(o.ServiceName) || o.ServiceName == "orchestra")
                o.ServiceName = serviceName;
        });

        builder.Services.AddSingleton<ContainerLogReader>();
        builder.Services.TryAddEnumerable(
            ServiceDescriptor.Singleton<ILoggerProvider, RollingFileLoggerProvider>());

        return builder;
    }
}
