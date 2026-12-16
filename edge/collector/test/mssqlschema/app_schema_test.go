package mssqlschema

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/mstest"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

const (
	uid1 = "11111111-1111-4111-8111-111111111111"
	uid2 = "22222222-2222-4222-8222-222222222222"
	hash = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
)

// appColumn is one expected column of the app schema, in MSSQL terms (db-contract 3.5).
type appColumn struct {
	table, name, typ string
	maxLen           int  // CHARACTER_MAXIMUM_LENGTH; -1 = max; 0 = not a string
	bin2             bool // identifier columns must be BIN2
	nullable         bool
}

var appColumns = []appColumn{
	{"app_user", "id", "char", 36, true, false},
	{"app_user", "username", "varchar", 64, true, false},
	{"app_user", "display_name", "nvarchar", 200, false, false},
	{"app_user", "role", "varchar", 16, true, false},
	{"app_user", "password_hash", "varchar", 255, true, false},
	{"app_user", "disabled", "bit", 0, false, false},
	{"app_user", "failed_count", "int", 0, false, false},
	{"app_user", "locked_until", "datetime2", 0, false, true},
	{"app_user", "password_changed_at", "datetime2", 0, false, false},
	{"app_user", "created_at", "datetime2", 0, false, false},
	{"user_session", "id", "char", 36, true, false},
	{"user_session", "user_id", "char", 36, true, false},
	{"user_session", "token_hash", "char", 64, true, false},
	{"user_session", "created_at", "datetime2", 0, false, false},
	{"user_session", "last_seen_at", "datetime2", 0, false, false},
	{"user_session", "expires_at", "datetime2", 0, false, false},
	{"user_session", "ip", "varchar", 64, false, true},
	{"user_session", "user_agent", "nvarchar", 400, false, true},
	{"audit_event", "id", "bigint", 0, false, false},
	{"audit_event", "time", "datetime2", 0, false, false},
	{"audit_event", "actor_id", "char", 36, true, true},
	{"audit_event", "actor_name", "nvarchar", 200, false, true},
	{"audit_event", "action", "varchar", 64, true, false},
	{"audit_event", "target_type", "varchar", 64, true, true},
	{"audit_event", "target_id", "varchar", 128, true, true},
	{"audit_event", "ip", "varchar", 64, false, true},
	{"audit_event", "detail", "nvarchar", -1, false, false},
	{"hierarchy_node", "site_id", "varchar", 64, true, false},
	{"hierarchy_node", "id", "varchar", 64, true, false},
	{"hierarchy_node", "parent_id", "varchar", 64, true, true},
	{"hierarchy_node", "kind", "varchar", 16, true, false},
	{"hierarchy_node", "name", "nvarchar", 200, false, false},
	{"hierarchy_node", "device_id", "varchar", 64, true, true},
	{"hierarchy_node", "is_total", "bit", 0, false, false},
	{"hierarchy_node", "sort_order", "int", 0, false, false},
	{"hierarchy_node", "path", "varchar", 850, true, false},
	{"hierarchy_node", "depth", "int", 0, false, false},
	// 0011_hierarchy_diagram (task A2a)
	{"hierarchy_node", "icon", "varchar", 16, true, true},
	{"hierarchy_node", "rating_kv", "float", 0, false, true},
	{"hierarchy_node", "rating_kva", "float", 0, false, true},
	{"hierarchy_revision", "id", "bigint", 0, false, false},
	{"hierarchy_revision", "site_id", "varchar", 64, true, false},
	{"hierarchy_revision", "sha256", "char", 64, true, false},
	{"hierarchy_revision", "doc", "nvarchar", -1, false, false},
	{"hierarchy_revision", "created_by", "nvarchar", 200, false, false},
	{"hierarchy_revision", "created_at", "datetime2", 0, false, false},
	{"library_item", "id", "char", 36, true, false},
	{"library_item", "kind", "varchar", 32, true, false},
	{"library_item", "scope", "varchar", 16, true, false},
	{"library_item", "owner_id", "char", 36, true, false},
	{"library_item", "site_id", "varchar", 64, true, false},
	{"library_item", "name", "nvarchar", 200, false, false},
	{"library_item", "folder", "nvarchar", 200, false, false},
	{"library_item", "doc", "nvarchar", -1, false, false},
	{"library_item", "schema_version", "smallint", 0, false, false},
	{"library_item", "revision", "int", 0, false, false},
	{"library_item", "created_at", "datetime2", 0, false, false},
	{"library_item", "updated_at", "datetime2", 0, false, false},
	{"library_item", "deleted_at", "datetime2", 0, false, true},
	{"site_setting", "site_id", "varchar", 64, true, false},
	{"site_setting", "key", "varchar", 64, true, false},
	{"site_setting", "value", "nvarchar", -1, false, false},
	{"site_setting", "updated_at", "datetime2", 0, false, false},
	{"alarm_rule", "id", "char", 36, true, false},
	{"alarm_rule", "site_id", "varchar", 64, true, false},
	{"alarm_rule", "kind", "varchar", 32, true, false},
	{"alarm_rule", "scope_node_id", "varchar", 64, true, false},
	{"alarm_rule", "enabled", "bit", 0, false, false},
	{"alarm_rule", "priority", "varchar", 16, true, false},
	{"alarm_rule", "params", "nvarchar", -1, false, false},
	{"alarm_rule", "raise_delay_s", "int", 0, false, false},
	{"alarm_rule", "clear_delay_s", "int", 0, false, false},
	{"alarm_rule", "updated_at", "datetime2", 0, false, false},
	{"alarm", "id", "char", 36, true, false},
	{"alarm", "site_id", "varchar", 64, true, false},
	{"alarm", "rule_id", "char", 36, true, true},
	{"alarm", "kind", "varchar", 32, true, false},
	{"alarm", "device_id", "varchar", 64, true, false},
	{"alarm", "priority", "varchar", 16, true, false},
	{"alarm", "state", "varchar", 16, true, false},
	{"alarm", "started_at", "datetime2", 0, false, false},
	{"alarm", "cleared_at", "datetime2", 0, false, true},
	{"alarm", "peak_value", "float", 0, false, true},
	{"alarm", "last_value", "float", 0, false, true},
	{"alarm", "threshold", "float", 0, false, true},
	{"alarm", "unit", "varchar", 16, true, false},
	{"alarm", "tag_key", "varchar", 64, true, true},
	{"alarm", "direction", "varchar", 8, true, false},
	{"alarm", "detail", "nvarchar", -1, false, false},
	{"alarm", "acknowledged_at", "datetime2", 0, false, true},
	{"alarm", "acknowledged_by", "nvarchar", 200, false, true},
	{"alarm", "ack_note", "nvarchar", 500, false, true},
	// 0010_alarms_v2 (plan rev 3 AD-B13, B1.2; extremes X0.3)
	{"alarm_rule", "name", "nvarchar", 200, false, false},
	{"alarm_rule", "category", "varchar", 32, true, false},
	{"alarm_rule", "doc", "nvarchar", -1, false, true},
	{"alarm_rule", "is_system_override", "bit", 0, false, false},
	{"alarm_rule", "revision", "int", 0, false, false},
	{"alarm_rule", "created_by", "nvarchar", 200, false, true},
	{"alarm_rule", "created_at", "datetime2", 0, false, false},
	{"alarm_rule", "deleted_at", "datetime2", 0, false, true},
	{"alarm", "level", "varchar", 8, true, false},
	{"alarm", "category", "varchar", 32, true, false},
	{"alarm", "rule_revision", "int", 0, false, false},
	{"alarm", "extreme_value", "float", 0, false, true},
	{"alarm", "extreme_at", "datetime2", 0, false, true},
	{"alarm", "extreme_phase", "varchar", 2, true, true},
	{"alarm", "last_pickup_at", "datetime2", 0, false, true},
	{"alarm", "shelved_until", "datetime2", 0, false, true},
	{"alarm", "shelved_by", "nvarchar", 200, false, true},
	{"alarm", "shelve_note", "nvarchar", 500, false, true},
	{"alarm", "suppressed", "bit", 0, false, false},
	{"alarm", "incident_id", "char", 36, true, true},
	{"alarm", "chattering", "bit", 0, false, false},
	{"alarm", "revision", "int", 0, false, false},
	{"alarm_transition", "id", "bigint", 0, false, false},
	{"alarm_transition", "alarm_id", "char", 36, true, false},
	{"alarm_transition", "site_id", "varchar", 64, true, false},
	{"alarm_transition", "time", "datetime2", 0, false, false},
	{"alarm_transition", "kind", "varchar", 16, true, false},
	{"alarm_transition", "value", "float", 0, false, true},
	{"alarm_transition", "actor_id", "char", 36, true, true},
	{"alarm_transition", "actor_name", "nvarchar", 200, false, true},
	{"alarm_transition", "note", "nvarchar", 500, false, true},
	{"incident", "id", "char", 36, true, false},
	{"incident", "site_id", "varchar", 64, true, false},
	{"incident", "signature", "varchar", 256, true, false},
	{"incident", "category", "varchar", 32, true, false},
	{"incident", "title", "nvarchar", 200, false, false},
	{"incident", "started_at", "datetime2", 0, false, false},
	{"incident", "ended_at", "datetime2", 0, false, true},
	{"incident", "max_priority", "varchar", 16, true, false},
	{"incident", "alarm_count", "int", 0, false, false},
	{"incident", "device_count", "int", 0, false, false},
	{"system_setting", "key", "varchar", 64, true, false},
	{"system_setting", "value", "nvarchar", -1, false, false},
	{"system_setting", "updated_by", "nvarchar", 200, false, true},
	{"system_setting", "updated_at", "datetime2", 0, false, false},
	// 0012_app_device_setting (task B3.2)
	{"device_setting", "device_id", "varchar", 64, true, false},
	{"device_setting", "key", "varchar", 32, true, false},
	{"device_setting", "value", "nvarchar", -1, false, false},
	{"device_setting", "updated_by", "nvarchar", 200, false, true},
	{"device_setting", "updated_at", "datetime2", 0, false, false},
	// 0013_w5_demand_backup (task B2.6w)
	{"alarm_rule_w5_backup", "id", "char", 36, true, false},
	{"alarm_rule_w5_backup", "site_id", "varchar", 64, true, false},
	{"alarm_rule_w5_backup", "name", "nvarchar", 200, false, false},
	{"alarm_rule_w5_backup", "kind", "varchar", 32, true, false},
	{"alarm_rule_w5_backup", "category", "varchar", 32, true, false},
	{"alarm_rule_w5_backup", "enabled", "bit", 0, false, false},
	{"alarm_rule_w5_backup", "priority", "varchar", 16, true, false},
	{"alarm_rule_w5_backup", "scope_node_id", "varchar", 64, true, false},
	{"alarm_rule_w5_backup", "params", "nvarchar", -1, false, false},
	{"alarm_rule_w5_backup", "raise_delay_s", "int", 0, false, false},
	{"alarm_rule_w5_backup", "clear_delay_s", "int", 0, false, false},
	{"alarm_rule_w5_backup", "doc", "nvarchar", -1, false, true},
	{"alarm_rule_w5_backup", "is_system_override", "bit", 0, false, false},
	{"alarm_rule_w5_backup", "revision", "int", 0, false, false},
	{"alarm_rule_w5_backup", "created_by", "nvarchar", 200, false, true},
	{"alarm_rule_w5_backup", "created_at", "datetime2", 0, false, false},
	{"alarm_rule_w5_backup", "updated_at", "datetime2", 0, false, false},
	{"alarm_rule_w5_backup", "deleted_at", "datetime2", 0, false, true},
	{"alarm_rule_w5_backup", "action", "varchar", 16, true, true},
	{"alarm_rule_w5_backup", "merged_into", "char", 36, true, true},
	{"alarm_rule_w5_backup", "target_doc_before", "nvarchar", -1, false, true},
	{"alarm_rule_w5_backup", "target_enabled_before", "bit", 0, false, true},
	{"alarm_rule_w5_backup", "target_revision_before", "int", 0, false, true},
	{"alarm_rule_w5_backup", "target_updated_at_before", "datetime2", 0, false, true},
	{"alarm_rule_w5_backup", "converted_at", "datetime2", 0, false, true},
	// 0014_app_security (task B4.4)
	{"password_history", "id", "bigint", 0, false, false},
	{"password_history", "user_id", "char", 36, true, false},
	{"password_history", "password_hash", "varchar", 255, true, false},
	{"password_history", "created_at", "datetime2", 0, false, false},
	{"login_attempt", "id", "bigint", 0, false, false},
	{"login_attempt", "key", "varchar", 64, true, false},
	{"login_attempt", "attempted_at", "datetime2", 0, false, false},
	// 0015_app_reports (task B5.2)
	{"report_run", "id", "char", 36, true, false},
	{"report_run", "site_id", "varchar", 64, true, false},
	{"report_run", "template", "varchar", 32, true, false},
	{"report_run", "format", "varchar", 8, true, false},
	{"report_run", "status", "varchar", 16, true, false},
	{"report_run", "params", "nvarchar", -1, false, false},
	{"report_run", "error", "nvarchar", 500, false, true},
	{"report_run", "requested_by", "char", 36, true, false},
	{"report_run", "requested_at", "datetime2", 0, false, false},
	{"report_run", "started_at", "datetime2", 0, false, true},
	{"report_run", "finished_at", "datetime2", 0, false, true},
	{"report_run", "file_name", "nvarchar", 200, false, true},
	{"report_run", "file_size", "int", 0, false, true},
	{"report_run", "file_bytes", "varbinary", -1, false, true},
	{"kpi_denominator", "site_id", "varchar", 64, true, false},
	{"kpi_denominator", "id", "varchar", 64, true, false},
	{"kpi_denominator", "period_start", "datetime2", 0, false, false},
	{"kpi_denominator", "name", "nvarchar", 120, false, false},
	{"kpi_denominator", "unit", "nvarchar", 32, false, false},
	{"kpi_denominator", "period_grain", "varchar", 8, true, false},
	{"kpi_denominator", "value", "float", 0, false, false},
	{"kpi_denominator", "entered_by", "nvarchar", 200, false, true},
	{"kpi_denominator", "entered_at", "datetime2", 0, false, true},
}

// TestAppSchemaColumnTypes asserts the type mapping of db-contract 3.5 for app.*.
func TestAppSchemaColumnTypes(t *testing.T) {
	db := mstest.New(t).DB
	for _, c := range appColumns {
		var typ, coll *string
		var maxLen *int
		var nullable string
		err := db.QueryRowContext(ctx(t), `SELECT DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, COLLATION_NAME, IS_NULLABLE
			FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'app' AND TABLE_NAME = @p1 AND COLUMN_NAME = @p2`,
			c.table, c.name).Scan(&typ, &maxLen, &coll, &nullable)
		if err != nil {
			t.Errorf("app.%s.%s: %v", c.table, c.name, err)
			continue
		}
		id := "app." + c.table + "." + c.name
		if *typ != c.typ {
			t.Errorf("%s: type %s, want %s", id, *typ, c.typ)
		}
		if c.maxLen != 0 && (maxLen == nil || *maxLen != c.maxLen) {
			t.Errorf("%s: length %v, want %d", id, maxLen, c.maxLen)
		}
		if c.bin2 && (coll == nil || *coll != "Latin1_General_100_BIN2") {
			t.Errorf("%s: collation %v, want Latin1_General_100_BIN2", id, coll)
		}
		if (nullable == "YES") != c.nullable {
			t.Errorf("%s: nullable %s, want %v", id, nullable, c.nullable)
		}
	}
	// no column of app.* is unaccounted for
	if n := scalar[int](t, db, `SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'app'`); n != len(appColumns) {
		t.Errorf("app has %d columns, the test table lists %d", n, len(appColumns))
	}
}

func TestAppSchemaConstraints(t *testing.T) {
	db := mstest.New(t).DB
	seed(t, db)
	exec(t, db, `INSERT INTO dbo.device (id, site_id, name, template, unit_id, connection) VALUES ('mtr-11', 's1', N'Meter 11', 'pm5500', 11, N'tcp')`)
	usr := func(id, name, role string) string {
		return fmt.Sprintf(`INSERT INTO app.app_user (id, username, display_name, role, password_hash) VALUES ('%s', '%s', N'U', '%s', 'x')`, id, name, role)
	}
	exec(t, db, usr(uid1, "alice", "engineer"))
	mustFail(t, db, "app_user_role_check", usr(uid2, "bob", "root"))
	mustFail(t, db, "app_user_id_check", usr("NOT-A-UUID", "bob", "viewer"))
	mustFail(t, db, "app_user_username_key", usr(uid2, "alice", "viewer"))
	exec(t, db, usr(uid2, "Alice", "viewer")) // BIN2: case-sensitive

	ses := func(id, h string) string {
		return fmt.Sprintf(`INSERT INTO app.user_session (id, user_id, token_hash, expires_at) VALUES ('%s', '%s', '%s', SYSUTCDATETIME())`, id, uid1, h)
	}
	exec(t, db, ses(uid1, hash))
	mustFail(t, db, "user_session_token_hash_key", ses(uid2, hash))
	mustFail(t, db, "user_session_token_hash_check", ses(uid2, strings.ToUpper(hash)))
	exec(t, db, `DELETE FROM app.app_user WHERE id = '`+uid1+`'`) // library none yet; session cascades
	if n := scalar[int](t, db, `SELECT COUNT(*) FROM app.user_session`); n != 0 {
		t.Errorf("sessions after user delete = %d, want 0 (cascade)", n)
	}

	node := func(id, parent, kind, device string, total int, path string, depth int) string {
		p, d := "NULL", "NULL"
		if parent != "" {
			p = "'" + parent + "'"
		}
		if device != "" {
			d = "'" + device + "'"
		}
		return fmt.Sprintf(`INSERT INTO app.hierarchy_node (site_id, id, parent_id, kind, name, device_id, is_total, path, depth)
			VALUES ('s1', '%s', %s, '%s', N'n', %s, %d, '%s', %d)`, id, p, kind, d, total, path, depth)
	}
	exec(t, db, node("s1", "", "site", "", 0, "/s1/", 0))
	exec(t, db, node("prod", "s1", "area", "", 0, "/s1/prod/", 1))
	exec(t, db, node("m10", "s1", "meter", "mtr-10", 1, "/s1/m10/", 1))
	mustFail(t, db, "hierarchy_node_kind_check", node("x", "s1", "pump", "", 0, "/s1/x/", 1))
	mustFail(t, db, "hierarchy_node_meter_device_check", node("x", "prod", "meter", "", 0, "/s1/prod/x/", 2))
	mustFail(t, db, "hierarchy_node_meter_device_check", node("x", "prod", "feeder", "mtr-11", 0, "/s1/prod/x/", 2))
	mustFail(t, db, "hierarchy_node_total_check", node("x", "prod", "area", "", 1, "/s1/prod/x/", 2))
	mustFail(t, db, "hierarchy_node_root_check", node("y", "", "area", "", 0, "/s1/y/", 0))
	mustFail(t, db, "hierarchy_node_parent_fk", node("x", "nope", "area", "", 0, "/s1/x/", 1))
	mustFail(t, db, "hierarchy_node_path_key", node("x", "s1", "area", "", 0, "/s1/prod/", 1))
	mustFail(t, db, "hierarchy_node_device_key", node("m10b", "prod", "meter", "mtr-10", 0, "/s1/prod/m10b/", 2))

	// 0011_hierarchy_diagram: non-metered kinds, icon and ratings
	exec(t, db, node("util", "s1", "supply", "", 0, "/s1/util/", 1))
	exec(t, db, node("tx", "util", "transformer", "", 0, "/s1/util/tx/", 2))
	mustFail(t, db, "hierarchy_node_meter_device_check", node("sx", "s1", "supply", "mtr-11", 0, "/s1/sx/", 1))
	setNode := func(id, set string) string {
		return fmt.Sprintf(`UPDATE app.hierarchy_node SET %s WHERE site_id = 's1' AND id = '%s'`, set, id)
	}
	exec(t, db, setNode("util", "rating_kv = 11, icon = 'building'"))
	exec(t, db, setNode("tx", "rating_kv = 0.4, rating_kva = 1600"))
	mustFail(t, db, "hierarchy_node_icon_check", setNode("prod", "icon = 'sofa'"))
	mustFail(t, db, "hierarchy_node_rating_kv_check", setNode("tx", "rating_kv = 0"))
	mustFail(t, db, "hierarchy_node_rating_kv_check", setNode("prod", "rating_kv = 11"))
	mustFail(t, db, "hierarchy_node_rating_kva_check", setNode("util", "rating_kva = 500"))
	mustFail(t, db, "hierarchy_node_rating_kva_check", setNode("tx", "rating_kva = -1"))

	exec(t, db, usr(uid1, "alice", "engineer"))
	lib := func(id, kind, scope, doc string) string {
		return fmt.Sprintf(`INSERT INTO app.library_item (id, kind, scope, owner_id, site_id, name, doc) VALUES ('%s', '%s', '%s', '%s', 's1', N'D', N'%s')`,
			id, kind, scope, uid1, doc)
	}
	exec(t, db, lib(uid2, "dashboard", "shared", "{}"))
	mustFail(t, db, "library_item_kind_check", lib("33333333-3333-4333-8333-333333333333", "poster", "shared", "{}"))
	mustFail(t, db, "library_item_scope_check", lib("33333333-3333-4333-8333-333333333333", "dashboard", "public", "{}"))
	mustFail(t, db, "ck_library_item_doc_json", lib("33333333-3333-4333-8333-333333333333", "dashboard", "shared", "{bad"))

	exec(t, db, `INSERT INTO app.site_setting (site_id, [key], value) VALUES ('s1', 'contract_mdi_kw', N'{"v": 1500}')`)
	mustFail(t, db, "ck_site_setting_value_json", `INSERT INTO app.site_setting (site_id, [key], value) VALUES ('s1', 'k2', N'1500')`) // ISJSON rejects bare scalars
	mustFail(t, db, "ck_site_setting_value_json", `INSERT INTO app.site_setting (site_id, [key], value) VALUES ('s1', 'k', N'{bad')`)

	// ids come from sequences, explicit ids are accepted (contract R8)
	exec(t, db, `INSERT INTO app.audit_event (action, detail) VALUES ('login_ok', N'{}')`)
	exec(t, db, `INSERT INTO app.audit_event (id, action) VALUES (100, 'login_fail')`)
	mustFail(t, db, "ck_audit_event_detail_json", `INSERT INTO app.audit_event (action, detail) VALUES ('x', N'{bad')`)
	exec(t, db, `INSERT INTO app.hierarchy_revision (site_id, sha256, doc, created_by) VALUES ('s1', '`+hash+`', N'{}', N'alice')`)
	if n := scalar[int](t, db, `SELECT COUNT(*) FROM app.hierarchy_revision WHERE id >= 1`); n != 1 {
		t.Errorf("hierarchy_revision rows = %d, want 1", n)
	}

	// 0010_alarms_v2: alarm rule/occurrence extensions (extreme phase), transitions, incidents, system settings
	const rid = "44444444-4444-4444-8444-444444444444"
	exec(t, db, `INSERT INTO app.alarm_rule (id, site_id, kind, priority) VALUES ('`+rid+`', 's1', 'voltage_ln', 'high')`)
	mustFail(t, db, "alarm_rule_legacy_scope_key", `INSERT INTO app.alarm_rule (id, site_id, kind, priority) VALUES ('`+uid1+`', 's1', 'voltage_ln', 'high')`)
	exec(t, db, `INSERT INTO app.alarm_rule (id, site_id, kind, priority, doc, name) VALUES ('`+uid1+`', 's1', 'threshold', 'info', N'{}', N'r')`)
	mustFail(t, db, "alarm_rule_kind_check", `INSERT INTO app.alarm_rule (id, site_id, kind, priority) VALUES ('`+uid2+`', 's1', 'bogus', 'high')`)
	mustFail(t, db, "ck_alarm_rule_doc_json", `INSERT INTO app.alarm_rule (id, site_id, kind, priority, doc) VALUES ('`+uid2+`', 's1', 'stale', 'low', N'{bad')`)
	alm := func(id, phase, level string) string {
		return fmt.Sprintf(`INSERT INTO app.alarm (id, site_id, rule_id, kind, device_id, priority, state, started_at, direction, level, extreme_value, extreme_phase)
			VALUES ('%s', 's1', '%s', 'voltage_ln', 'mtr-10', 'high', 'active', SYSUTCDATETIME(), 'low', '%s', 180, %s)`, id, rid, level, phase)
	}
	exec(t, db, alm(uid1, "'L2'", "lo"))
	mustFail(t, db, "alarm_active_key", alm(uid2, "NULL", "lo")) // one active alarm per rule, meter and level
	exec(t, db, alm(uid2, "NULL", "lolo"))
	// NULL rule_id (deleted rule) counts as equal: one active alarm per device and level (same as PG NULLS NOT DISTINCT)
	nullRule := func(id string) string {
		return `INSERT INTO app.alarm (id, site_id, rule_id, kind, device_id, priority, state, started_at, direction)
			VALUES ('` + id + `', 's1', NULL, 'voltage_ln', 'mtr-11', 'high', 'active', SYSUTCDATETIME(), 'low')`
	}
	exec(t, db, nullRule("55555555-5555-4555-8555-555555555555"))
	mustFail(t, db, "alarm_active_key", nullRule("66666666-6666-4666-8666-666666666666"))
	mustFail(t, db, "alarm_extreme_phase_check", alm("33333333-3333-4333-8333-333333333333", "'L4'", "hi"))
	mustFail(t, db, "alarm_level_check", alm("33333333-3333-4333-8333-333333333333", "NULL", "mid"))
	exec(t, db, `INSERT INTO app.alarm_transition (alarm_id, site_id, kind, value) VALUES ('`+uid1+`', 's1', 'pickup', 180)`)
	mustFail(t, db, "alarm_transition_kind_check", `INSERT INTO app.alarm_transition (alarm_id, site_id, kind) VALUES ('`+uid1+`', 's1', 'explode')`)
	mustFail(t, db, "fk_alarm_transition_alarm", `INSERT INTO app.alarm_transition (alarm_id, site_id, kind) VALUES ('33333333-3333-4333-8333-333333333333', 's1', 'ack')`)
	exec(t, db, `DELETE FROM app.alarm WHERE id = '`+uid1+`'`)
	if n := scalar[int](t, db, `SELECT COUNT(*) FROM app.alarm_transition`); n != 0 {
		t.Errorf("transitions after alarm delete = %d, want 0 (cascade)", n)
	}
	exec(t, db, `INSERT INTO app.incident (id, site_id, signature, title, started_at, max_priority) VALUES ('`+uid1+`', 's1', 'sig', N'T', SYSUTCDATETIME(), 'high')`)
	mustFail(t, db, "incident_priority_check", `INSERT INTO app.incident (id, site_id, signature, title, started_at, max_priority) VALUES ('`+uid2+`', 's1', 'sig', N'T', SYSUTCDATETIME(), 'urgent')`)
	exec(t, db, `INSERT INTO app.system_setting ([key], value) VALUES ('alarm_retention_days', N'{"v": 730}')`)
	mustFail(t, db, "ck_system_setting_value_json", `INSERT INTO app.system_setting ([key], value) VALUES ('k', N'730')`)

	// 0012_app_device_setting: one row per (device, key), three allowed keys, JSON value with v > 0, device FK
	exec(t, db, `INSERT INTO app.device_setting (device_id, [key], value) VALUES ('mtr-10', 'rated_current_a', N'{"v": 400}')`)
	mustFail(t, db, "pk_device_setting", `INSERT INTO app.device_setting (device_id, [key], value) VALUES ('mtr-10', 'rated_current_a', N'{"v": 500}')`)
	mustFail(t, db, "ck_device_setting_key", `INSERT INTO app.device_setting (device_id, [key], value) VALUES ('mtr-10', 'bogus', N'{"v": 1}')`)
	mustFail(t, db, "ck_device_setting_value_json", `INSERT INTO app.device_setting (device_id, [key], value) VALUES ('mtr-10', 'rated_kva', N'{bad')`)
	mustFail(t, db, "ck_device_setting_value_json", `INSERT INTO app.device_setting (device_id, [key], value) VALUES ('mtr-10', 'rated_kva', N'{"v": 0}')`)
	mustFail(t, db, "ck_device_setting_value_json", `INSERT INTO app.device_setting (device_id, [key], value) VALUES ('mtr-10', 'rated_kva', N'{"v": "x"}')`)
	mustFail(t, db, "fk_device_setting_device", `INSERT INTO app.device_setting (device_id, [key], value) VALUES ('no-such', 'rated_kva', N'{"v": 1}')`)
}

func TestAppRolePermissions(t *testing.T) {
	db := mstest.New(t).DB
	if scalar[int](t, db, `SELECT CASE WHEN DATABASE_PRINCIPAL_ID(N'ems_app_role') IS NULL THEN 0 ELSE 1 END`) != 1 {
		t.Fatal("ems_app_role missing")
	}
	exec(t, db, `CREATE USER app_probe WITHOUT LOGIN`)
	exec(t, db, `ALTER ROLE ems_app_role ADD MEMBER app_probe`)
	has := func(perm, obj string) bool {
		var n int
		err := db.QueryRowContext(ctx(t), `EXECUTE AS USER = 'app_probe'; SELECT CAST(ISNULL(HAS_PERMS_BY_NAME(@p1, 'OBJECT', @p2), 0) AS int); REVERT;`, obj, perm).Scan(&n)
		if err != nil {
			t.Fatalf("has_perms %s %s: %v", perm, obj, err)
		}
		return n == 1
	}
	for _, c := range []struct{ perm, obj string }{
		{"INSERT", "app.app_user"}, {"UPDATE", "app.library_item"}, {"DELETE", "app.user_session"},
		{"SELECT", "app.audit_event"}, {"UPDATE", "app.audit_event_id_seq"},
		{"INSERT", "app.alarm_transition"}, {"UPDATE", "app.alarm_transition_id_seq"}, {"UPDATE", "app.device_setting"},
		{"SELECT", "dbo.sample_1m"}, {"SELECT", "dbo.energy_daily_v"}, {"SELECT", "dbo.device"},
	} {
		if !has(c.perm, c.obj) {
			t.Errorf("ems_app_role lacks %s on %s", c.perm, c.obj)
		}
	}
	for _, c := range []struct{ perm, obj string }{
		{"INSERT", "dbo.sample"}, {"UPDATE", "dbo.device"}, {"DELETE", "dbo.site"}, {"SELECT", "dbo.schema_migrations"},
	} {
		if has(c.perm, c.obj) {
			t.Errorf("ems_app_role must not have %s on %s", c.perm, c.obj)
		}
	}
}

// TestAppSchemaParity compares the app table and column names with PostgreSQL migration 0007.
func TestAppSchemaParity(t *testing.T) {
	ms := mstest.New(t).DB
	pgDSN := pgtest.New(t)
	pg, err := pgx.Connect(ctx(t), pgDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = pg.Close(context.Background()) }()

	pgCols := map[string][]string{}
	prows, err := pg.Query(ctx(t), `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'app'`)
	if err != nil {
		t.Fatal(err)
	}
	for prows.Next() {
		var tn, cn string
		if err := prows.Scan(&tn, &cn); err != nil {
			t.Fatal(err)
		}
		pgCols[tn] = append(pgCols[tn], cn)
	}
	prows.Close()

	msCols := map[string][]string{}
	mrows, err := ms.QueryContext(ctx(t), `SELECT TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'app'`)
	if err != nil {
		t.Fatal(err)
	}
	for mrows.Next() {
		var tn, cn string
		if err := mrows.Scan(&tn, &cn); err != nil {
			t.Fatal(err)
		}
		msCols[tn] = append(msCols[tn], cn)
	}
	_ = mrows.Close()

	// SQL Server is frozen at migration 0015 (OD-09): 18 app tables, never more. PostgreSQL may have more
	// tables and columns (PG-only features); every SQL Server table and column must still exist in PostgreSQL.
	if len(msCols) != 18 || len(pgCols) < 18 {
		t.Errorf("app tables: pg %d (at least 18), mssql %d (frozen at 18)", len(pgCols), len(msCols))
	}
	for _, msg := range frozenParityDiff("app", pgCols, msCols) {
		t.Error(msg)
	}
}
