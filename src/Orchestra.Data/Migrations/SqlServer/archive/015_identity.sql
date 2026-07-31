-- Tenancy, principals, and identity schema (spec/openspecs/access-control.md).
-- Tenants: isolation boundary with two deployment postures (shared / dedicated).
-- Principals: unified table for humans and agents.
-- Users: just-in-time provisioned on first authenticated request.

IF OBJECT_ID('Tenants', 'U') IS NULL
BEGIN
    CREATE TABLE Tenants (
        Id NVARCHAR(12) NOT NULL,
        Name NVARCHAR(255) NOT NULL,
        Slug NVARCHAR(100) NOT NULL,
        IdpTenantId NVARCHAR(255) NULL,
        Status NVARCHAR(50) NOT NULL CONSTRAINT DF_Tenants_Status DEFAULT 'active',
        Mode NVARCHAR(50) NOT NULL CONSTRAINT DF_Tenants_Mode DEFAULT 'shared',
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Tenants_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_Tenants PRIMARY KEY (Id),
        CONSTRAINT UQ_Tenants_Slug UNIQUE (Slug)
    );
    CREATE INDEX IX_Tenants_IdpTenantId ON Tenants (IdpTenantId);
END

IF OBJECT_ID('Principals', 'U') IS NULL
BEGIN
    CREATE TABLE Principals (
        Id NVARCHAR(12) NOT NULL,
        TenantId NVARCHAR(12) NOT NULL,
        Kind NVARCHAR(50) NOT NULL,
        DisplayName NVARCHAR(255) NOT NULL,
        Enabled BIT NOT NULL CONSTRAINT DF_Principals_Enabled DEFAULT 1,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Principals_CreatedAt DEFAULT GETUTCDATE(),
        CONSTRAINT PK_Principals PRIMARY KEY (Id),
        CONSTRAINT FK_Principals_TenantId FOREIGN KEY (TenantId) REFERENCES Tenants(Id)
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
        CONSTRAINT FK_Users_PrincipalId FOREIGN KEY (PrincipalId) REFERENCES Principals(Id),
        CONSTRAINT FK_Users_TenantId FOREIGN KEY (TenantId) REFERENCES Tenants(Id),
        CONSTRAINT UQ_Users_TenantId_IdpSubject UNIQUE (TenantId, IdpSubject)
    );
    CREATE INDEX IX_Users_TenantId_IdpSubject ON Users (TenantId, IdpSubject);
END

-- Seed one tenant (guarded to allow idempotent re-runs).
IF NOT EXISTS (SELECT 1 FROM Tenants WHERE Id = 'seedtenant01')
BEGIN
    INSERT INTO Tenants (Id, Name, Slug, IdpTenantId, Status, Mode)
    VALUES ('seedtenant01', 'Default', 'default', NULL, 'active', 'shared');
END
