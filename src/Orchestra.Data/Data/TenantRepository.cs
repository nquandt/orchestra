using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

/// <summary>
/// Tenants themselves.
///
/// <para>Like <see cref="PrincipalRepository"/>, this takes no <see cref="AccessScope"/>: resolving which
/// tenant a request belongs to necessarily precedes having a scope for it. Every method here looks a
/// tenant up by an identifier the caller already holds and returns only that tenant's own row — it is
/// never a path to another tenant's <i>data</i>.</para>
/// </summary>
public class TenantRepository
{
    private readonly IDbConnectionFactory _factory;

    public TenantRepository(IDbConnectionFactory factory) => _factory = factory;

    public async Task<Tenant?> GetByIdAsync(string id)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Tenant>(
            "SELECT * FROM Tenants WHERE Id = @Id", new { Id = id });
    }

    public async Task<Tenant?> GetByIdpTenantIdAsync(string idpTenantId)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Tenant>(
            "SELECT * FROM Tenants WHERE IdpTenantId = @IdpTenantId", new { IdpTenantId = idpTenantId });
    }

    public async Task<Tenant?> GetBySlugAsync(string slug)
    {
        using var conn = _factory.CreateConnection();
        return await conn.QueryFirstOrDefaultAsync<Tenant>(
            "SELECT * FROM Tenants WHERE Slug = @Slug", new { Slug = slug });
    }
}
