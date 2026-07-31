using Dapper;
using Orchestra.Domain.Models;

namespace Orchestra.Data;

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
