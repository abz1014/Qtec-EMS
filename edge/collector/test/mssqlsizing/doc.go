// Package mssqlsizing holds the SQL Server sizing measurement of task H8 (docs/sqlserver-hybrid-plan.md,
// section 4.4). The test itself is behind the `sizing` build tag and runs only on workflow_dispatch
// (mssql-ci.yml, input sizing=true):
//
//	go test -tags sizing -run TestSizing -v -timeout 90m ./test/mssqlsizing/
package mssqlsizing
