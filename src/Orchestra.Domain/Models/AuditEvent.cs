namespace Orchestra.Domain.Models;

/// <summary>
/// Audit event: append-only record of authority changes (grants, capabilities, limits, visibility, shares, cap breaches, non-human merges, tenant status).
/// No repository may expose an update or delete path against this table — it is append-only by design, the property that makes the log trustworthy as evidence.
/// </summary>
public class AuditEvent
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string TenantId { get; set; } = string.Empty;
    public DateTime OccurredAt { get; set; } = DateTime.UtcNow;
    public string ActorType { get; set; } = string.Empty;
    public string? ActorId { get; set; }
    public string Action { get; set; } = string.Empty;
    public string SubjectType { get; set; } = string.Empty;
    public string? SubjectId { get; set; }
    public string? BeforeJson { get; set; }
    public string? AfterJson { get; set; }
    public string? Origin { get; set; }
}

/// <summary>
/// Platform audit event: records control-plane actions (tenant create/delete/suspend, cap assignment).
/// Separate from AuditEvents for two reasons: tenant creation has no tenant to scope to at event time,
/// and control-plane records must never be reachable through GET /api/audit.
/// TenantId is nullable and carries no foreign key — the row must survive the tenant's deletion.
/// Append-only; no repository may expose an update or delete path against this table.
/// </summary>
public class PlatformAuditEvent
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public DateTime OccurredAt { get; set; } = DateTime.UtcNow;
    public string ActorRef { get; set; } = string.Empty;
    public string Action { get; set; } = string.Empty;
    public string? TenantId { get; set; }
    public string? BeforeJson { get; set; }
    public string? AfterJson { get; set; }
}
