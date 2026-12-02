-- 0001_core_meta.down.sql
DROP TABLE IF EXISTS dbo.config_revision;
DROP TABLE IF EXISTS dbo.tag;
DROP TABLE IF EXISTS dbo.device;
DROP TABLE IF EXISTS dbo.site;
GO
DROP SEQUENCE IF EXISTS dbo.config_revision_id_seq;
DROP SEQUENCE IF EXISTS dbo.tag_id_seq;
GO
