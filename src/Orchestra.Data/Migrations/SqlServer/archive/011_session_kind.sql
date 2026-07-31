-- Remote interactive sessions (spec/openspecs/remote-sessions.md).
-- NULL = autonomous job (default); 'remote' = interactive remote session.

IF COL_LENGTH('Jobs', 'SessionKind') IS NULL
    ALTER TABLE Jobs ADD SessionKind NVARCHAR(32) NULL;
