package migrate

import (
	"reflect"
	"testing"
)

func TestSplitBatches(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want []string
	}{
		{"basic", "SELECT 1;\nGO\nSELECT 2;\nGO\n", []string{"SELECT 1;", "SELECT 2;"}},
		{"crlf and case", "SELECT 1;\r\ngo\r\nSELECT 2;", []string{"SELECT 1;", "SELECT 2;"}},
		{"indented go with comment", "A\n  GO -- done\nB", []string{"A", "B"}},
		{"empty batches dropped", "GO\n\nGO\nA\nGO\n-- only comment\nGO", []string{"A", "-- only comment"}},
		{"go inside block comment", "A\n/*\nGO\n*/\nB\nGO\nC", []string{"A\n/*\nGO\n*/\nB", "C"}},
		{"nested block comment", "/* a /* b */\nGO\n*/ X\nGO\nY", []string{"/* a /* b */\nGO\n*/ X", "Y"}},
		{"go inside string", "SELECT 'a\nGO\nb';\nGO\nZ", []string{"SELECT 'a\nGO\nb';", "Z"}},
		{"escaped quote", "SELECT 'it''s';\nGO\nZ", []string{"SELECT 'it''s';", "Z"}},
		{"go word in statement", "SELECT GOAL FROM t\nGO\nQ", []string{"SELECT GOAL FROM t", "Q"}},
		{"repeat count", "A\nGO 3\nB", []string{"A", "A", "A", "B"}},
		{"line comment hides quote", "-- it's\nA\nGO\nB", []string{"-- it's\nA", "B"}},
		{"bom", "\ufeffA\nGO", []string{"A"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := SplitBatches(c.in); !reflect.DeepEqual(got, c.want) {
				t.Fatalf("got %q want %q", got, c.want)
			}
		})
	}
}
