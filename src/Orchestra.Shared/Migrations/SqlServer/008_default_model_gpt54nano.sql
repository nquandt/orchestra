-- Revert default model to gpt-5.4-nano (007 had switched to DeepSeek-V4-Flash).
IF EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME = 'Projects')
BEGIN
    UPDATE Projects
    SET DefaultModel = 'gpt-5.4-nano'
    WHERE DefaultModel = 'DeepSeek-V4-Flash';
END
