-- =============================================================================
-- Orchestra baseline schema (spec/openspecs/access-control.md, ADR-16).
--
-- This file replaces the 001..015 migration chain, which is retained for history
-- under Migrations/SqlServer/archive/ and is no longer embedded. The forward-only
-- migration rule is deliberately reset HERE AND ONLY HERE, at the last point where
-- all data is disposable test data (ADR-16 §12). There is no backfill: DbUp journals
-- by script name, so this baseline only applies to a new or dropped database.
--
-- Invariants this schema exists to enforce:
--   * TenantId is NOT NULL on every tenant-owned table, denormalized deliberately so
--     that no scoping query needs a join to determine tenancy (including the SSE hot path).
--   * TenantId is the LEADING COLUMN of every composite index on a tenant-owned table.
--   * Slug/name uniqueness is scoped per tenant, never global.
--
-- Kept portable-flavoured (no CTEs, window functions, MERGE, or NEWID tricks) so the
-- baseline survives the Turso gateway direction in spec/openspecs/datastore-service.md.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- Tenancy and principals
-- -----------------------------------------------------------------------------

-- Tenants is the root of the isolation hierarchy and is the one table with no
-- TenantId of its own.
IF OBJECT_ID('Tenants', 'U') IS NULL
BEGIN
    CREATE TABLE Tenants (
        Id NVARCHAR(12) NOT NULL,
        Name NVARCHAR(255) NOT NULL,
        Slug NVARCHAR(100) NOT NULL,
        -- Nullable: self-serve tenants have no identity-provider organization claim.
        -- Resolution falls back to Orchestra's own membership (spec: Identity provider posture).
        IdpTenantId NVARCHAR(255) NULL,
        Status NVARCHAR(50) NOT NULL CONSTRAINT DF_Tenants_Status DEFAULT 'active',
        Mode NVARCHAR(50) NOT NULL CONSTRAINT DF_Tenants_Mode DEFAULT 'shared',
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Tenants_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_Tenants PRIMARY KEY (Id),
        CONSTRAINT UQ_Tenants_Slug UNIQUE (Slug)
    );
    CREATE INDEX IX_Tenants_IdpTenantId ON Tenants (IdpTenantId);
END

-- One table for humans and agents, so both flow through identical authorization code.
IF OBJECT_ID('Principals', 'U') IS NULL
BEGIN
    CREATE TABLE Principals (
        Id NVARCHAR(12) NOT NULL,
        TenantId NVARCHAR(12) NOT NULL,
        Kind NVARCHAR(50) NOT NULL,             -- user | agent | system
        DisplayName NVARCHAR(255) NOT NULL,
        Enabled BIT NOT NULL CONSTRAINT DF_Principals_Enabled DEFAULT 1,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Principals_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_Principals PRIMARY KEY (Id),
        CONSTRAINT FK_Principals_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id)
    );
    CREATE INDEX IX_Principals_TenantId_Kind ON Principals (TenantId, Kind);
END

IF OBJECT_ID('Users', 'U') IS NULL
BEGIN
    CREATE TABLE Users (
        PrincipalId NVARCHAR(12) NOT NULL,
        TenantId NVARCHAR(12) NOT NULL,
        IdpSubject NVARCHAR(255) NOT NULL,
        -- Nullable: not every identity provider returns an email claim.
        Email NVARCHAR(255) NULL,
        LastSeenAt DATETIME2 NULL,
        CONSTRAINT PK_Users PRIMARY KEY (PrincipalId),
        CONSTRAINT FK_Users_Principals FOREIGN KEY (PrincipalId) REFERENCES Principals(Id),
        CONSTRAINT FK_Users_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id),
        -- Per tenant, NOT global: the same person may exist in several tenants.
        CONSTRAINT UQ_Users_TenantId_IdpSubject UNIQUE (TenantId, IdpSubject)
    );
END


-- -----------------------------------------------------------------------------
-- Teams — the unit of human access inside a tenant
-- -----------------------------------------------------------------------------

IF OBJECT_ID('Teams', 'U') IS NULL
BEGIN
    CREATE TABLE Teams (
        Id NVARCHAR(12) NOT NULL,
        TenantId NVARCHAR(12) NOT NULL,
        Name NVARCHAR(255) NOT NULL,
        Slug NVARCHAR(100) NOT NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Teams_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_Teams PRIMARY KEY (Id),
        CONSTRAINT FK_Teams_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id),
        CONSTRAINT UQ_Teams_TenantId_Slug UNIQUE (TenantId, Slug)
    );
END

-- TenantId is carried here even though it is derivable through TeamId: membership is
-- read on the authorization path for every request, and that lookup must not join.
IF OBJECT_ID('TeamMembers', 'U') IS NULL
BEGIN
    CREATE TABLE TeamMembers (
        TeamId NVARCHAR(12) NOT NULL,
        PrincipalId NVARCHAR(12) NOT NULL,
        TenantId NVARCHAR(12) NOT NULL,
        Role NVARCHAR(50) NOT NULL,             -- owner | admin | member
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_TeamMembers_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_TeamMembers PRIMARY KEY (TeamId, PrincipalId),
        CONSTRAINT FK_TeamMembers_Teams FOREIGN KEY (TeamId) REFERENCES Teams(Id),
        CONSTRAINT FK_TeamMembers_Principals FOREIGN KEY (PrincipalId) REFERENCES Principals(Id),
        CONSTRAINT FK_TeamMembers_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id)
    );
    -- Resolving "which teams is this principal on" is the hot path for scope construction.
    CREATE INDEX IX_TeamMembers_TenantId_PrincipalId ON TeamMembers (TenantId, PrincipalId);
END


-- -----------------------------------------------------------------------------
-- Projects, repos, jobs, tasks, events
-- -----------------------------------------------------------------------------

IF OBJECT_ID('Projects', 'U') IS NULL
BEGIN
    CREATE TABLE Projects (
        Id NVARCHAR(12) NOT NULL,
        -- TRANSITIONAL DEFAULT (remove in phase 5): the repositories do not yet supply
        -- TenantId/TeamId — AccessScope makes that a compile-time requirement in phase 5.
        -- Until then these defaults keep NOT NULL honest without breaking existing writes.
        TenantId NVARCHAR(12) NOT NULL CONSTRAINT DF_Projects_TenantId DEFAULT 'seedtenant01',
        TeamId NVARCHAR(12) NOT NULL CONSTRAINT DF_Projects_TeamId DEFAULT 'seedteam0001',
        Name NVARCHAR(255) NOT NULL,
        RepoUrl NVARCHAR(1000) NOT NULL,
        Branch NVARCHAR(255) NOT NULL CONSTRAINT DF_Projects_Branch DEFAULT 'main',
        DefaultModel NVARCHAR(255) NOT NULL CONSTRAINT DF_Projects_DefaultModel DEFAULT 'gpt-5.4-nano',
        DefaultMode NVARCHAR(50) NOT NULL CONSTRAINT DF_Projects_DefaultMode DEFAULT 'wait-for-human',
        Visibility NVARCHAR(50) NOT NULL CONSTRAINT DF_Projects_Visibility DEFAULT 'team',  -- team | private
        CreatedByPrincipalId NVARCHAR(12) NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Projects_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_Projects PRIMARY KEY (Id),
        CONSTRAINT FK_Projects_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id),
        CONSTRAINT FK_Projects_Teams FOREIGN KEY (TeamId) REFERENCES Teams(Id)
    );
    CREATE INDEX IX_Projects_TenantId_TeamId ON Projects (TenantId, TeamId);
    CREATE INDEX IX_Projects_TenantId_CreatedAt ON Projects (TenantId, CreatedAt DESC);
END

IF OBJECT_ID('ProjectGrants', 'U') IS NULL
BEGIN
    CREATE TABLE ProjectGrants (
        ProjectId NVARCHAR(12) NOT NULL,
        PrincipalId NVARCHAR(12) NOT NULL,
        TenantId NVARCHAR(12) NOT NULL,
        Role NVARCHAR(50) NOT NULL,             -- admin | member | viewer
        GrantedByPrincipalId NVARCHAR(12) NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_ProjectGrants_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_ProjectGrants PRIMARY KEY (ProjectId, PrincipalId),
        CONSTRAINT FK_ProjectGrants_Projects FOREIGN KEY (ProjectId) REFERENCES Projects(Id),
        CONSTRAINT FK_ProjectGrants_Principals FOREIGN KEY (PrincipalId) REFERENCES Principals(Id),
        CONSTRAINT FK_ProjectGrants_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id)
    );
    CREATE INDEX IX_ProjectGrants_TenantId_PrincipalId ON ProjectGrants (TenantId, PrincipalId);
END

IF OBJECT_ID('Repos', 'U') IS NULL
BEGIN
    CREATE TABLE Repos (
        Id NVARCHAR(12) NOT NULL,
        -- TRANSITIONAL DEFAULT (remove in phase 5): the repositories do not yet supply
        -- TenantId/TeamId — AccessScope makes that a compile-time requirement in phase 5.
        -- Until then these defaults keep NOT NULL honest without breaking existing writes.
        TenantId NVARCHAR(12) NOT NULL CONSTRAINT DF_Repos_TenantId DEFAULT 'seedtenant01',
        TeamId NVARCHAR(12) NOT NULL CONSTRAINT DF_Repos_TeamId DEFAULT 'seedteam0001',
        Name NVARCHAR(255) NOT NULL,
        Url NVARCHAR(1000) NOT NULL,
        DefaultBranch NVARCHAR(255) NOT NULL CONSTRAINT DF_Repos_DefaultBranch DEFAULT 'main',
        CredentialName NVARCHAR(255) NULL,
        Provider NVARCHAR(50) NOT NULL CONSTRAINT DF_Repos_Provider DEFAULT 'unknown',
        Description NVARCHAR(2000) NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Repos_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_Repos PRIMARY KEY (Id),
        CONSTRAINT FK_Repos_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id),
        CONSTRAINT FK_Repos_Teams FOREIGN KEY (TeamId) REFERENCES Teams(Id),
        -- Was UNIQUE(Name) in 012_repos.sql. Global uniqueness here would mean one tenant
        -- registering "api" prevents every other tenant from doing the same.
        CONSTRAINT UQ_Repos_TenantId_Name UNIQUE (TenantId, Name)
    );
    CREATE INDEX IX_Repos_TenantId_TeamId ON Repos (TenantId, TeamId);
END

IF OBJECT_ID('ProjectRepos', 'U') IS NULL
BEGIN
    CREATE TABLE ProjectRepos (
        ProjectId NVARCHAR(12) NOT NULL,
        RepoId NVARCHAR(12) NOT NULL,
        TenantId NVARCHAR(12) NOT NULL,
        CONSTRAINT PK_ProjectRepos PRIMARY KEY (ProjectId, RepoId),
        CONSTRAINT FK_ProjectRepos_Projects FOREIGN KEY (ProjectId) REFERENCES Projects(Id),
        CONSTRAINT FK_ProjectRepos_Repos FOREIGN KEY (RepoId) REFERENCES Repos(Id),
        CONSTRAINT FK_ProjectRepos_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id)
    );
    CREATE INDEX IX_ProjectRepos_TenantId_RepoId ON ProjectRepos (TenantId, RepoId);
END

-- A session is a Jobs row with SessionKind='remote'. There is no sessions table.
IF OBJECT_ID('Jobs', 'U') IS NULL
BEGIN
    CREATE TABLE Jobs (
        Id NVARCHAR(12) NOT NULL,
        -- TRANSITIONAL DEFAULT (remove in phase 5): the repositories do not yet supply
        -- TenantId/TeamId — AccessScope makes that a compile-time requirement in phase 5.
        -- Until then these defaults keep NOT NULL honest without breaking existing writes.
        TenantId NVARCHAR(12) NOT NULL CONSTRAINT DF_Jobs_TenantId DEFAULT 'seedtenant01',
        TeamId NVARCHAR(12) NOT NULL CONSTRAINT DF_Jobs_TeamId DEFAULT 'seedteam0001',
        ProjectId NVARCHAR(12) NULL,
        TaskId NVARCHAR(12) NULL,
        RepoUrl NVARCHAR(1000) NOT NULL,
        Branch NVARCHAR(255) NOT NULL CONSTRAINT DF_Jobs_Branch DEFAULT 'main',
        Prompt NVARCHAR(MAX) NOT NULL,
        Model NVARCHAR(255) NOT NULL CONSTRAINT DF_Jobs_Model DEFAULT 'gpt-5.4-nano',
        Status NVARCHAR(50) NOT NULL CONSTRAINT DF_Jobs_Status DEFAULT 'Queued',
        ContainerId NVARCHAR(255) NULL,
        ContainerHost NVARCHAR(1000) NULL,
        ContainerPort INT NOT NULL CONSTRAINT DF_Jobs_ContainerPort DEFAULT 8765,
        CredentialName NVARCHAR(255) NULL,
        -- Defaults key on ActorType, not on row type: a human session is private, agent and
        -- system work is team-visible (spec: Sessions and job visibility).
        Visibility NVARCHAR(50) NOT NULL CONSTRAINT DF_Jobs_Visibility DEFAULT 'team',  -- private | project | team
        ActorType NVARCHAR(50) NOT NULL CONSTRAINT DF_Jobs_ActorType DEFAULT 'system',  -- user | agent | system
        ActorId NVARCHAR(255) NULL,
        TriggeredByJobId NVARCHAR(12) NULL,
        Origin NVARCHAR(50) NOT NULL CONSTRAINT DF_Jobs_Origin DEFAULT 'api',           -- dashboard | cli | api | processor | agent
        -- Legacy provenance string, superseded by the actor columns above. Still dual-written:
        -- the worker reads it as JOB_CREATED_BY to detect continuation jobs
        -- (Orchestra.Worker/src/config.ts). Removing the column requires changing that worker
        -- contract in lockstep — deferred to phase 8.
        CreatedBy NVARCHAR(255) NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Jobs_CreatedAt DEFAULT GETUTCDATE(),
        StartedAt DATETIME2 NULL,
        CompletedAt DATETIME2 NULL,
        ResultSummary NVARCHAR(MAX) NULL,
        ErrorMessage NVARCHAR(MAX) NULL,
        WorkBranch NVARCHAR(255) NULL,
        GitCommitSha NVARCHAR(64) NULL,
        PrUrl NVARCHAR(2048) NULL,
        PrDescription NVARCHAR(MAX) NULL,
        IsArchived BIT NOT NULL CONSTRAINT DF_Jobs_IsArchived DEFAULT 0,
        PrId INT NULL,
        PrProvider NVARCHAR(32) NULL,
        PrStatus NVARCHAR(32) NULL,
        PrStatusCheckedAt DATETIME2 NULL,
        SessionKind NVARCHAR(32) NULL,          -- NULL = autonomous job; 'remote' = interactive session
        ReposJson NVARCHAR(MAX) NULL,           -- denormalized multi-repo snapshot; NULL = legacy single-repo
        InputTokens BIGINT NOT NULL CONSTRAINT DF_Jobs_InputTokens DEFAULT 0,
        OutputTokens BIGINT NOT NULL CONSTRAINT DF_Jobs_OutputTokens DEFAULT 0,
        CacheReadTokens BIGINT NOT NULL CONSTRAINT DF_Jobs_CacheReadTokens DEFAULT 0,
        CacheWriteTokens BIGINT NOT NULL CONSTRAINT DF_Jobs_CacheWriteTokens DEFAULT 0,
        CostUsd DECIMAL(10, 4) NOT NULL CONSTRAINT DF_Jobs_CostUsd DEFAULT 0,
        CONSTRAINT PK_Jobs PRIMARY KEY (Id),
        CONSTRAINT FK_Jobs_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id),
        CONSTRAINT FK_Jobs_Teams FOREIGN KEY (TeamId) REFERENCES Teams(Id)
    );
    CREATE INDEX IX_Jobs_TenantId_Status ON Jobs (TenantId, Status);
    CREATE INDEX IX_Jobs_TenantId_CreatedAt ON Jobs (TenantId, CreatedAt DESC);
    CREATE INDEX IX_Jobs_TenantId_ProjectId ON Jobs (TenantId, ProjectId);
    -- Rolling spend is SUM(CostUsd) by actor over a window (spec: Spend and rate caps).
    CREATE INDEX IX_Jobs_TenantId_ActorId_CreatedAt ON Jobs (TenantId, ActorId, CreatedAt);
END

IF OBJECT_ID('Tasks', 'U') IS NULL
BEGIN
    CREATE TABLE Tasks (
        Id NVARCHAR(12) NOT NULL,
        -- TRANSITIONAL DEFAULT (remove in phase 5): the repositories do not yet supply
        -- TenantId/TeamId — AccessScope makes that a compile-time requirement in phase 5.
        -- Until then these defaults keep NOT NULL honest without breaking existing writes.
        TenantId NVARCHAR(12) NOT NULL CONSTRAINT DF_Tasks_TenantId DEFAULT 'seedtenant01',
        TeamId NVARCHAR(12) NOT NULL CONSTRAINT DF_Tasks_TeamId DEFAULT 'seedteam0001',
        ProjectId NVARCHAR(12) NOT NULL,
        ParentId NVARCHAR(12) NULL,
        AssignedJobId NVARCHAR(12) NULL,
        Title NVARCHAR(500) NOT NULL,
        Description NVARCHAR(MAX) NOT NULL CONSTRAINT DF_Tasks_Description DEFAULT '',
        Status NVARCHAR(50) NOT NULL CONSTRAINT DF_Tasks_Status DEFAULT 'Pending',
        Priority INT NOT NULL CONSTRAINT DF_Tasks_Priority DEFAULT 100,
        RoleId NVARCHAR(100) NULL,
        Mode NVARCHAR(50) NOT NULL CONSTRAINT DF_Tasks_Mode DEFAULT 'wait-for-human',
        DependencyIds NVARCHAR(MAX) NULL,
        DependencyRule NVARCHAR(10) NOT NULL CONSTRAINT DF_Tasks_DependencyRule DEFAULT 'all',
        ResultSummary NVARCHAR(MAX) NULL,
        ResultArtifacts NVARCHAR(MAX) NULL,
        SessionId NVARCHAR(255) NULL,
        GitBranch NVARCHAR(255) NULL,
        ActorType NVARCHAR(50) NOT NULL CONSTRAINT DF_Tasks_ActorType DEFAULT 'system',
        ActorId NVARCHAR(255) NULL,
        TriggeredByJobId NVARCHAR(12) NULL,
        Origin NVARCHAR(50) NOT NULL CONSTRAINT DF_Tasks_Origin DEFAULT 'api',
        -- Phase 3 removes CreatedBy (see the note on Jobs above).
        CreatedBy NVARCHAR(255) NOT NULL CONSTRAINT DF_Tasks_CreatedBy DEFAULT 'system',
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Tasks_CreatedAt DEFAULT GETUTCDATE(),
        StartedAt DATETIME2 NULL,
        CompletedAt DATETIME2 NULL,
        CONSTRAINT PK_Tasks PRIMARY KEY (Id),
        CONSTRAINT FK_Tasks_Projects FOREIGN KEY (ProjectId) REFERENCES Projects(Id),
        CONSTRAINT FK_Tasks_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id),
        CONSTRAINT FK_Tasks_Teams FOREIGN KEY (TeamId) REFERENCES Teams(Id)
    );
    CREATE INDEX IX_Tasks_TenantId_ProjectId ON Tasks (TenantId, ProjectId);
    CREATE INDEX IX_Tasks_TenantId_Status ON Tasks (TenantId, Status);
END

IF OBJECT_ID('JobEvents', 'U') IS NULL
BEGIN
    CREATE TABLE JobEvents (
        Id NVARCHAR(12) NOT NULL,
        -- TRANSITIONAL DEFAULT (remove in phase 5): the repositories do not yet supply
        -- TenantId/TeamId — AccessScope makes that a compile-time requirement in phase 5.
        -- Until then these defaults keep NOT NULL honest without breaking existing writes.
        TenantId NVARCHAR(12) NOT NULL CONSTRAINT DF_JobEvents_TenantId DEFAULT 'seedtenant01',
        TeamId NVARCHAR(12) NOT NULL CONSTRAINT DF_JobEvents_TeamId DEFAULT 'seedteam0001',
        JobId NVARCHAR(12) NOT NULL,
        EventType NVARCHAR(255) NOT NULL,
        Data NVARCHAR(MAX) NOT NULL,
        ServiceBusMessageId NVARCHAR(128) NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_JobEvents_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_JobEvents PRIMARY KEY (Id),
        CONSTRAINT FK_JobEvents_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id),
        CONSTRAINT FK_JobEvents_Teams FOREIGN KEY (TeamId) REFERENCES Teams(Id)
    );
    CREATE INDEX IX_JobEvents_TenantId_JobId_CreatedAt ON JobEvents (TenantId, JobId, CreatedAt);
    -- Service Bus dedupe key. Deliberately NOT tenant-scoped: the message id is globally
    -- unique by construction, and this index exists to make redelivery idempotent, not to scope.
    CREATE UNIQUE INDEX UX_JobEvents_ServiceBusMessageId ON JobEvents (ServiceBusMessageId)
        WHERE ServiceBusMessageId IS NOT NULL;
END


-- -----------------------------------------------------------------------------
-- Agent identities, grants, and spend limits
-- -----------------------------------------------------------------------------

IF OBJECT_ID('AgentIdentities', 'U') IS NULL
BEGIN
    CREATE TABLE AgentIdentities (
        PrincipalId NVARCHAR(12) NOT NULL,
        TenantId NVARCHAR(12) NOT NULL,
        Slug NVARCHAR(100) NOT NULL,
        -- NULL means tenant-owned: how an agent spanning every project is expressed
        -- without belonging to any team.
        OwnerTeamId NVARCHAR(12) NULL,
        Source NVARCHAR(50) NOT NULL CONSTRAINT DF_AgentIdentities_Source DEFAULT 'declared',  -- declared | managed
        SourceRef NVARCHAR(1000) NULL,          -- file path + commit for declared identities
        CapabilitiesJson NVARCHAR(MAX) NULL,
        Enabled BIT NOT NULL CONSTRAINT DF_AgentIdentities_Enabled DEFAULT 1,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_AgentIdentities_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_AgentIdentities PRIMARY KEY (PrincipalId),
        CONSTRAINT FK_AgentIdentities_Principals FOREIGN KEY (PrincipalId) REFERENCES Principals(Id),
        CONSTRAINT FK_AgentIdentities_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id),
        CONSTRAINT FK_AgentIdentities_Teams FOREIGN KEY (OwnerTeamId) REFERENCES Teams(Id),
        CONSTRAINT UQ_AgentIdentities_TenantId_Slug UNIQUE (TenantId, Slug)
    );
END

IF OBJECT_ID('AgentGrants', 'U') IS NULL
BEGIN
    CREATE TABLE AgentGrants (
        Id NVARCHAR(12) NOT NULL,
        TenantId NVARCHAR(12) NOT NULL,
        AgentPrincipalId NVARCHAR(12) NOT NULL,
        ScopeType NVARCHAR(50) NOT NULL,        -- tenant | team | project
        ScopeId NVARCHAR(12) NULL,              -- NULL for tenant scope
        -- v1 restricts tenant-scope grants to 'viewer'; enforced in application code because
        -- a CHECK constraint here would not survive the portability requirement cleanly.
        Role NVARCHAR(50) NOT NULL,             -- admin | member | viewer
        GrantedByPrincipalId NVARCHAR(12) NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_AgentGrants_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_AgentGrants PRIMARY KEY (Id),
        CONSTRAINT FK_AgentGrants_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id),
        CONSTRAINT FK_AgentGrants_Principals FOREIGN KEY (AgentPrincipalId) REFERENCES Principals(Id)
    );
    CREATE INDEX IX_AgentGrants_TenantId_AgentPrincipalId ON AgentGrants (TenantId, AgentPrincipalId);
END

IF OBJECT_ID('SpendLimits', 'U') IS NULL
BEGIN
    CREATE TABLE SpendLimits (
        Id NVARCHAR(12) NOT NULL,
        TenantId NVARCHAR(12) NOT NULL,
        SubjectType NVARCHAR(50) NOT NULL,      -- principal | team | tenant
        SubjectId NVARCHAR(12) NULL,            -- NULL when SubjectType = tenant
        PeriodDays INT NOT NULL CONSTRAINT DF_SpendLimits_PeriodDays DEFAULT 30,
        LimitUsd DECIMAL(10, 4) NULL,
        MaxJobsPerDay INT NULL,
        MaxConcurrentJobs INT NULL,
        -- Dollars and throughput are different controls on different timescales: a tenant can
        -- be well within budget and still saturate the shared Foundry deployment's TPM quota.
        MaxTokensPerMinute BIGINT NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_SpendLimits_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_SpendLimits PRIMARY KEY (Id),
        CONSTRAINT FK_SpendLimits_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id),
        CONSTRAINT UQ_SpendLimits_TenantId_Subject UNIQUE (TenantId, SubjectType, SubjectId)
    );
END


-- -----------------------------------------------------------------------------
-- Session sharing
-- -----------------------------------------------------------------------------

-- A share conveys transcript access, never project access. 'collaborator' additionally
-- requires the grantee to hold current project read, checked at grant AND at use.
IF OBJECT_ID('SessionShares', 'U') IS NULL
BEGIN
    CREATE TABLE SessionShares (
        JobId NVARCHAR(12) NOT NULL,
        PrincipalId NVARCHAR(12) NOT NULL,
        TenantId NVARCHAR(12) NOT NULL,
        Role NVARCHAR(50) NOT NULL,             -- viewer | collaborator
        GrantedByPrincipalId NVARCHAR(12) NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_SessionShares_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_SessionShares PRIMARY KEY (JobId, PrincipalId),
        CONSTRAINT FK_SessionShares_Jobs FOREIGN KEY (JobId) REFERENCES Jobs(Id),
        CONSTRAINT FK_SessionShares_Principals FOREIGN KEY (PrincipalId) REFERENCES Principals(Id),
        CONSTRAINT FK_SessionShares_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id)
    );
    CREATE INDEX IX_SessionShares_TenantId_PrincipalId ON SessionShares (TenantId, PrincipalId);
END


-- -----------------------------------------------------------------------------
-- Audit
-- -----------------------------------------------------------------------------

-- Append-only. No repository may expose an update or delete path against this table.
-- Records authority changes, not work — work provenance lives in the actor columns.
IF OBJECT_ID('AuditEvents', 'U') IS NULL
BEGIN
    CREATE TABLE AuditEvents (
        Id NVARCHAR(12) NOT NULL,
        TenantId NVARCHAR(12) NOT NULL,
        OccurredAt DATETIME2 NOT NULL CONSTRAINT DF_AuditEvents_OccurredAt DEFAULT GETUTCDATE(),
        ActorType NVARCHAR(50) NOT NULL,
        ActorId NVARCHAR(255) NULL,
        Action NVARCHAR(100) NOT NULL,
        SubjectType NVARCHAR(50) NOT NULL,
        SubjectId NVARCHAR(255) NULL,
        BeforeJson NVARCHAR(MAX) NULL,
        AfterJson NVARCHAR(MAX) NULL,
        Origin NVARCHAR(50) NULL,
        CONSTRAINT PK_AuditEvents PRIMARY KEY (Id),
        CONSTRAINT FK_AuditEvents_Tenants FOREIGN KEY (TenantId) REFERENCES Tenants(Id)
    );
    CREATE INDEX IX_AuditEvents_TenantId_OccurredAt ON AuditEvents (TenantId, OccurredAt DESC);
    CREATE INDEX IX_AuditEvents_TenantId_SubjectType_SubjectId
        ON AuditEvents (TenantId, SubjectType, SubjectId);
END

-- Separate from AuditEvents for two reasons: tenant creation has no tenant to scope to,
-- and control-plane records must never be reachable through GET /api/audit. TenantId is
-- nullable here and carries NO foreign key — the row must survive the tenant's deletion.
IF OBJECT_ID('PlatformAuditEvents', 'U') IS NULL
BEGIN
    CREATE TABLE PlatformAuditEvents (
        Id NVARCHAR(12) NOT NULL,
        OccurredAt DATETIME2 NOT NULL CONSTRAINT DF_PlatformAuditEvents_OccurredAt DEFAULT GETUTCDATE(),
        ActorRef NVARCHAR(255) NOT NULL,        -- infrastructure identity, never a Principals row
        Action NVARCHAR(100) NOT NULL,
        TenantId NVARCHAR(12) NULL,
        BeforeJson NVARCHAR(MAX) NULL,
        AfterJson NVARCHAR(MAX) NULL,
        CONSTRAINT PK_PlatformAuditEvents PRIMARY KEY (Id)
    );
    CREATE INDEX IX_PlatformAuditEvents_OccurredAt ON PlatformAuditEvents (OccurredAt DESC);
END


-- -----------------------------------------------------------------------------
-- Seed
--
-- One tenant, one team, and the Unscoped sentinel project. No human principal is seeded:
-- principals are JIT-provisioned from the token on first authenticated request, so a
-- hand-seeded row would only duplicate that with a guessed IdpSubject.
-- -----------------------------------------------------------------------------

IF NOT EXISTS (SELECT 1 FROM Tenants WHERE Id = 'seedtenant01')
BEGIN
    INSERT INTO Tenants (Id, Name, Slug, IdpTenantId, Status, Mode)
    VALUES ('seedtenant01', N'Default', N'default', NULL, 'active', 'shared');
END

IF NOT EXISTS (SELECT 1 FROM Teams WHERE Id = 'seedteam0001')
BEGIN
    INSERT INTO Teams (Id, TenantId, Name, Slug)
    VALUES ('seedteam0001', 'seedtenant01', N'Default', N'default');
END

-- Sentinel project for tasks not scoped to a repo-backed project (RootProject.Id).
IF NOT EXISTS (SELECT 1 FROM Projects WHERE Id = '000000000000')
BEGIN
    INSERT INTO Projects (Id, TenantId, TeamId, Name, RepoUrl, Branch, DefaultModel, DefaultMode, Visibility)
    VALUES ('000000000000', 'seedtenant01', 'seedteam0001', N'Unscoped', N'', N'main',
            N'gpt-5.4-nano', N'wait-for-human', 'team');
END
