package storage

import (
	"context"
	"strings"
	"testing"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
)

func TestOpenUnknownEngine(t *testing.T) {
	_, err := Open(context.Background(), config.Database{Engine: "nosuch"}, "")
	if err == nil || !strings.Contains(err.Error(), `"nosuch"`) {
		t.Fatalf("err = %v", err)
	}
}
