//go:build tools

// Package deps pins third-party dependencies that are not yet imported by
// production code so that "go mod tidy" keeps them in go.mod.
package deps

import (
	_ "github.com/google/uuid"
	_ "github.com/jackc/pgx/v5"
	_ "github.com/jackc/pgx/v5/pgxpool"
	_ "github.com/kardianos/service"
	_ "github.com/prometheus/client_golang/prometheus"
	_ "github.com/prometheus/client_golang/prometheus/promhttp"
	_ "github.com/simonvetter/modbus"
	_ "github.com/stretchr/testify/require"
	_ "gopkg.in/natefinch/lumberjack.v2"
	_ "gopkg.in/yaml.v3"
	_ "modernc.org/sqlite"
)
