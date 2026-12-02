package migrate

import (
	"regexp"
	"strconv"
	"strings"
)

var goLine = regexp.MustCompile(`(?i)^\s*GO(?:\s+(\d+))?\s*(?:--.*)?$`)

// SplitBatches splits a T-SQL script on sqlcmd/SSMS style "GO" lines (a line
// holding only GO, optionally followed by a repeat count and a -- comment).
// A GO inside a /* block comment */ (nested comments count) or inside a
// string literal is not a separator. Empty batches are dropped; "GO n"
// repeats the preceding batch n times.
func SplitBatches(script string) []string {
	script = strings.TrimPrefix(script, "\ufeff")
	var out []string
	var cur []string
	depth := 0
	inStr := false
	flush := func(count int) {
		text := strings.Join(cur, "\n")
		cur = nil
		if strings.TrimSpace(text) == "" {
			return
		}
		for i := 0; i < count; i++ {
			out = append(out, text)
		}
	}
	for _, line := range strings.Split(script, "\n") {
		line = strings.TrimRight(line, "\r")
		if depth == 0 && !inStr {
			if m := goLine.FindStringSubmatch(line); m != nil {
				count := 1
				if m[1] != "" {
					if n, err := strconv.Atoi(m[1]); err == nil && n > 0 {
						count = n
					}
				}
				flush(count)
				continue
			}
		}
		cur = append(cur, line)
		depth, inStr = scanLine(line, depth, inStr)
	}
	flush(1)
	return out
}

// scanLine advances the comment/string state over one line.
func scanLine(line string, depth int, inStr bool) (int, bool) {
	for i := 0; i < len(line); i++ {
		c := line[i]
		switch {
		case depth > 0:
			if c == '*' && i+1 < len(line) && line[i+1] == '/' {
				depth--
				i++
			} else if c == '/' && i+1 < len(line) && line[i+1] == '*' {
				depth++
				i++
			}
		case inStr:
			if c == '\'' {
				if i+1 < len(line) && line[i+1] == '\'' {
					i++ // escaped quote
				} else {
					inStr = false
				}
			}
		case c == '\'':
			inStr = true
		case c == '-' && i+1 < len(line) && line[i+1] == '-':
			return depth, inStr // rest of the line is a comment
		case c == '/' && i+1 < len(line) && line[i+1] == '*':
			depth++
			i++
		}
	}
	return depth, inStr
}
