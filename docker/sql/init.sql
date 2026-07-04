IF NOT EXISTS (SELECT name FROM sys.databases WHERE name = N'orchestradb-v2')
BEGIN
  CREATE DATABASE [orchestradb-v2];
END
GO
