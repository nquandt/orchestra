using System.Reflection;
using Xunit;

namespace Orchestra.Shared.Tests;

/// <summary>
/// Enforces the ADR-13 layering rules: Domain has no Azure/SQL dependencies,
/// Data has no Service Bus dependency. These rules are what let the layers
/// grow independently — keep them true or update the ADR first.
/// </summary>
public class ArchitectureConformanceTests
{
    private static string[] ReferencedAssemblyNames(Assembly assembly) =>
        assembly.GetReferencedAssemblies().Select(a => a.Name ?? "").ToArray();

    [Fact]
    public void Domain_references_no_azure_or_sql_assemblies()
    {
        var refs = ReferencedAssemblyNames(typeof(Orchestra.Domain.Models.Job).Assembly);

        var forbidden = refs.Where(r =>
            r.StartsWith("Azure.", StringComparison.OrdinalIgnoreCase) ||
            r.StartsWith("Microsoft.Data.", StringComparison.OrdinalIgnoreCase) ||
            r.StartsWith("Dapper", StringComparison.OrdinalIgnoreCase) ||
            r.StartsWith("DbUp", StringComparison.OrdinalIgnoreCase)).ToArray();

        Assert.True(forbidden.Length == 0,
            $"Orchestra.Domain must stay dependency-free (ADR-13). Forbidden references: {string.Join(", ", forbidden)}");
    }

    [Fact]
    public void Data_references_no_service_bus()
    {
        var refs = ReferencedAssemblyNames(typeof(Orchestra.Data.DbConnectionFactory).Assembly);

        var forbidden = refs.Where(r =>
            r.Contains("ServiceBus", StringComparison.OrdinalIgnoreCase)).ToArray();

        Assert.True(forbidden.Length == 0,
            $"Orchestra.Data must not depend on Service Bus (ADR-13). Forbidden references: {string.Join(", ", forbidden)}");
    }

    [Fact]
    public void Domain_does_not_reference_data_or_orchestration()
    {
        var refs = ReferencedAssemblyNames(typeof(Orchestra.Domain.Models.Job).Assembly);

        Assert.DoesNotContain(refs, r =>
            r is "Orchestra.Data" or "Orchestra.Orchestration");
    }
}
