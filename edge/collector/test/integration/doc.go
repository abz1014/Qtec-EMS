// Package integration holds the Phase 2a end-to-end test suite: the real
// collector application (internal/app) runs against the Modbus test server
// (test/simserver), a throwaway TimescaleDB database (internal/testutil/pgtest)
// and a TCP proxy in front of the database (test/tcpproxy) that simulates
// outages. All tests are skipped unless EMS_TEST_DSN is set; see README.md.
package integration
