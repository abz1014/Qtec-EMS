-- 0014_app_security.down.sql : reverse of 0014_app_security.up.sql.
-- Documented data loss: the password history and the stored failed-login counts. Users, sessions and audit rows are
-- not touched.

DROP TABLE IF EXISTS app.login_attempt;
GO
DROP TABLE IF EXISTS app.password_history;
GO
