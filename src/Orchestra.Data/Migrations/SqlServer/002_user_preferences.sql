-- User preferences: per-person settings, keyed on the principal.
--
-- Scoped to (PrincipalId) rather than (TenantId, PrincipalId) because PrincipalId is already
-- tenant-unique — Users carries TenantId and UQ_Users_TenantId_IdpSubject makes the same human a
-- *different* principal in each tenant. Adding TenantId here would let the two disagree.
--
-- Rows are created lazily on first write. Absent means "no explicit choice", which is not the same
-- as "off": the resolution order is user preference → deployment default, so a missing row must
-- fall through rather than override.
-- The resolved answer is recorded on the job, not read live when the sandbox starts.
--
-- Two reasons. The Processor provisions the sandbox some time after creation and has no idea which
-- human asked for it, so it cannot consult a preference. And a preference changed mid-session must
-- not retroactively change what a running session does — the decision belongs to the moment the
-- session was created.
IF COL_LENGTH('Jobs', 'AutoPush') IS NULL
BEGIN
    ALTER TABLE Jobs ADD AutoPush BIT NULL;
END

IF OBJECT_ID('UserPreferences', 'U') IS NULL
BEGIN
    CREATE TABLE UserPreferences (
        PrincipalId NVARCHAR(12) NOT NULL,
        -- NULL = defer to the deployment default (Orchestra:Sessions:AutoPush).
        -- Publishing a branch to a shared remote is exactly the kind of thing a newcomer should
        -- opt into deliberately, so nothing here is defaulted to on.
        SessionAutoPush BIT NULL,
        UpdatedAt DATETIME2 NOT NULL CONSTRAINT DF_UserPreferences_UpdatedAt DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_UserPreferences PRIMARY KEY (PrincipalId),
        CONSTRAINT FK_UserPreferences_Principals FOREIGN KEY (PrincipalId) REFERENCES Principals(Id)
    );
END
