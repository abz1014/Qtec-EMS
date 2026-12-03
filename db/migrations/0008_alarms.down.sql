-- 0008_alarms.down.sql : reverse of 0008_alarms.up.sql (alarm rules and alarm history are lost).
DROP TABLE IF EXISTS app.alarm;
DROP TABLE IF EXISTS app.alarm_rule;
