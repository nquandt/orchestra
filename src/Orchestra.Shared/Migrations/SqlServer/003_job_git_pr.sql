IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('Jobs') AND name = 'WorkBranch')
    ALTER TABLE Jobs ADD WorkBranch NVARCHAR(255) NULL;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('Jobs') AND name = 'GitCommitSha')
    ALTER TABLE Jobs ADD GitCommitSha NVARCHAR(64) NULL;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('Jobs') AND name = 'PrUrl')
    ALTER TABLE Jobs ADD PrUrl NVARCHAR(2048) NULL;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('Jobs') AND name = 'PrDescription')
    ALTER TABLE Jobs ADD PrDescription NVARCHAR(MAX) NULL;
