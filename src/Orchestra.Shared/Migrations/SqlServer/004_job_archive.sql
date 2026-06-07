IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('Jobs') AND name = 'IsArchived')
    ALTER TABLE Jobs ADD IsArchived BIT NOT NULL CONSTRAINT DF_Jobs_IsArchived DEFAULT 0;
