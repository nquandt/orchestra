namespace Orchestra.Domain.Models;

/// <summary>
/// Audit action names — the operations recorded in AuditEvents.
/// These represent authority changes: grants, capabilities, limits, visibility, shares, cap breaches, non-human merges, tenant status.
/// </summary>
public static class AuditActions
{
    // Team membership
    public const string TeamMembershipAdded = "TeamMembershipAdded";
    public const string TeamMembershipRemoved = "TeamMembershipRemoved";
    public const string TeamMembershipRoleChanged = "TeamMembershipRoleChanged";

    // Project grants
    public const string ProjectGrantIssued = "ProjectGrantIssued";
    public const string ProjectGrantRevoked = "ProjectGrantRevoked";

    // Agent grants
    public const string AgentGrantIssued = "AgentGrantIssued";
    public const string AgentGrantRevoked = "AgentGrantRevoked";

    // Agent identity
    public const string AgentIdentityCreated = "AgentIdentityCreated";
    public const string AgentCapabilitiesChanged = "AgentCapabilitiesChanged";
    public const string AgentEnabled = "AgentEnabled";
    public const string AgentDisabled = "AgentDisabled";

    // Spend limits
    public const string SpendLimitCreated = "SpendLimitCreated";
    public const string SpendLimitChanged = "SpendLimitChanged";
    public const string CapBreach = "CapBreach";

    // Session visibility
    public const string SessionVisibilityChanged = "SessionVisibilityChanged";
    public const string SessionShareIssued = "SessionShareIssued";
    public const string SessionShareRevoked = "SessionShareRevoked";

    // Non-human merge
    public const string NonHumanPrMerge = "NonHumanPrMerge";

    // Tenant status
    public const string TenantStatusChanged = "TenantStatusChanged";
}

/// <summary>
/// Audit subject types — the entity being acted upon in an audit event.
/// Corresponds to the subject columns in AuditEvents (SubjectType, SubjectId).
/// </summary>
public static class AuditSubjectTypes
{
    public const string TeamMembership = "TeamMembership";
    public const string ProjectGrant = "ProjectGrant";
    public const string AgentGrant = "AgentGrant";
    public const string AgentIdentity = "AgentIdentity";
    public const string SpendLimit = "SpendLimit";
    public const string SessionShare = "SessionShare";
    public const string Job = "Job";
    public const string Tenant = "Tenant";
}
