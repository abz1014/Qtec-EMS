package commission

import (
	"context"
	"encoding/csv"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// Facts are the connection and device facts printed at the top of a report.
type Facts struct {
	Version         string
	Platform        string
	DeviceID        string
	DeviceName      string
	SiteName        string // the site config's site name, "" without a config
	ConnID          string
	ConnType        string
	Endpoint        string // host:port, or serial settings
	UnitID          uint8
	Timeout         time.Duration
	Retries         int
	Delay           time.Duration
	Samples         int
	Interval        time.Duration
	MaxCommFailures int

	// Site inputs of the sign-off limits and the sign-off names (F-13). None of
	// them has a default: a nil nominal voltage or an empty Feeder means that
	// check is reported as not checked.
	NominalLN *float64
	NominalLL *float64
	Feeder    string
	Engineer  string
	ClientRep string
	// The sign-off roles, free text; a name is only accepted with its role (F6).
	EngineerRole  string
	ClientRepRole string
}

// identityWriteIns are the rows of the identity table that the engineer fills
// in by hand when the template has no register for them.
var identityWriteIns = []struct{ key, label string }{
	{"serial_number", "Serial number"},
	{"ct_primary", "CT primary"},
	{"ct_secondary", "CT secondary"},
	{"vt_primary", "VT/PT primary"},
	{"vt_secondary", "VT/PT secondary"},
	{"wiring_mode", "Wiring mode"},
	{"", "Meter model (exact, from the label)"},
	{"", "Firmware version"},
}

// maxKWLine is written in by hand: sign-off needs the meter's Max kW (I-2).
const maxKWLine = "Max kW set in the EMS: ____________ kW (required before signing)"

// MaxSignoffLength is the longest sign-off name or role the PDF and Excel
// renderer accepts, counted as it counts (UTF-16 code units).
const MaxSignoffLength = 200

// SignoffProblem says what is wrong with the sign-off names and roles, or "".
// A name needs a role and a role needs a name (owner F6); a report with no
// sign-off at all is allowed (the table is then filled in by hand).
func (f Facts) SignoffProblem() string {
	for _, s := range []struct{ who, name, role string }{
		{"engineer", f.Engineer, f.EngineerRole},
		{"client-rep", f.ClientRep, f.ClientRepRole},
	} {
		n, r := strings.TrimSpace(s.name), strings.TrimSpace(s.role)
		switch {
		case len(utf16.Encode([]rune(s.name))) > MaxSignoffLength:
			return fmt.Sprintf("the text of -%s is longer than %d characters", s.who, MaxSignoffLength)
		case len(utf16.Encode([]rune(s.role))) > MaxSignoffLength:
			return fmt.Sprintf("the text of -%s-role is longer than %d characters", s.who, MaxSignoffLength)
		case n != "" && r == "":
			return fmt.Sprintf("the sign-off name for -%s needs a role: add -%s-role TEXT", s.who, s.who)
		case n == "" && r != "":
			return fmt.Sprintf("the sign-off role for -%s needs a name: add -%s NAME", s.who, s.who)
		}
	}
	return ""
}

// signoffRole is the text of the Role column: the role given, else the fixed label.
func signoffRole(role, label string) string {
	if strings.TrimSpace(role) != "" {
		return label + ": " + strings.TrimSpace(role)
	}
	return label
}

// Sample is one read of one point.
type Sample struct {
	Outcome Outcome
	Words   []uint16
	Decoded *Decoded // nil unless the read worked
}

// PointResult is every sample of one template point.
type PointResult struct {
	Label   string // identity values only: the template's label
	Tag     config.Tag
	FC      int
	Wire    uint16
	Samples []Sample
}

// BlockResult is one read of a template block exactly as the collector reads it.
type BlockResult struct {
	Block   config.Block
	Wire    uint16
	Outcome Outcome
}

// Report is a finished commissioning run.
type Report struct {
	Facts        Facts
	Template     *config.Template
	Started      time.Time
	Finished     time.Time
	Blocks       []BlockResult
	Points       []PointResult
	Identity     []PointResult // serial number, CT/PT ratios, wiring mode, when the template lists them
	Stats        Stats
	StoppedEarly bool
	StopReason   string // last communication failure, when the run stopped early
}

// Commission reads every block once and every point of tpl Samples times,
// read-only, and records what came back. It never stops on a bad value, only
// on cancellation or on MaxCommFailures consecutive communication failures.
func Commission(ctx context.Context, q *Requester, tpl *config.Template, f Facts) (*Report, error) {
	if f.Samples < 1 {
		f.Samples = 1
	}
	rep := &Report{Facts: f, Template: tpl, Started: time.Now().UTC().Truncate(time.Second)}

	for _, b := range tpl.Blocks {
		fc, err := driver.ParseFunctionCode(b.Function)
		if err != nil {
			return nil, fmt.Errorf("block %s: %w", b.Name, err)
		}
		w, err := WireAddr(tpl.Addressing, b.Start)
		if err != nil {
			return nil, fmt.Errorf("block %s: %w", b.Name, err)
		}
		_, out := q.Read(ctx, fc, w, uint16(b.Count))
		rep.Blocks = append(rep.Blocks, BlockResult{Block: b, Wire: w, Outcome: out})
	}

	for _, it := range tpl.Identity {
		w, err := WireAddr(tpl.Addressing, it.Addr)
		if err != nil {
			return nil, fmt.Errorf("identity %s: %w", it.Key, err)
		}
		fc, err := driver.ParseFunctionCode(it.Function)
		if err != nil {
			return nil, fmt.Errorf("identity %s: %w", it.Key, err)
		}
		tag := it.AsTag()
		words, out := q.Read(ctx, fc, w, uint16(tag.Words()))
		sm := Sample{Outcome: out}
		if out.OK() {
			sm.Words = words
			d := DecodeTag(tag, words, tpl.WordOrder)
			sm.Decoded = &d
		}
		rep.Identity = append(rep.Identity, PointResult{Label: it.Label, Tag: tag, FC: it.Function, Wire: w, Samples: []Sample{sm}})
	}

	rep.Points = make([]PointResult, len(tpl.Tags))
	for i, t := range tpl.Tags {
		blk := tpl.Block(t.Block)
		if blk == nil {
			return nil, fmt.Errorf("point %s: unknown block %q", t.Key, t.Block)
		}
		w, err := WireAddr(tpl.Addressing, t.Addr)
		if err != nil {
			return nil, fmt.Errorf("point %s: %w", t.Key, err)
		}
		rep.Points[i] = PointResult{Tag: t, FC: blk.Function, Wire: w}
	}
	for s := 0; s < f.Samples; s++ {
		if s > 0 && (q.Tripped() || ctx.Err() != nil) {
			break
		}
		if s > 0 && f.Interval > 0 {
			select {
			case <-ctx.Done():
			case <-time.After(f.Interval):
			}
		}
		for i := range rep.Points {
			p := &rep.Points[i]
			fc, _ := driver.ParseFunctionCode(p.FC)
			words, out := q.Read(ctx, fc, p.Wire, uint16(p.Tag.Words()))
			sm := Sample{Outcome: out}
			if out.OK() {
				sm.Words = words
				d := DecodeTag(p.Tag, words, tpl.WordOrder)
				sm.Decoded = &d
			}
			p.Samples = append(p.Samples, sm)
		}
		if ctx.Err() != nil {
			break
		}
	}
	rep.Finished = time.Now().UTC().Truncate(time.Second)
	rep.Stats = q.Stats
	rep.StoppedEarly = q.Tripped()
	if rep.StoppedEarly {
		rep.StopReason = q.LastFailure.Reason()
	}
	return rep, nil
}

func (p PointResult) lastTried() Sample {
	for i := len(p.Samples) - 1; i >= 0; i-- {
		if p.Samples[i].Outcome.Class != ClassSkipped {
			return p.Samples[i]
		}
	}
	return p.Samples[len(p.Samples)-1]
}

func (p PointResult) lastGood() (Sample, bool) {
	for i := len(p.Samples) - 1; i >= 0; i-- {
		if p.Samples[i].Outcome.OK() {
			return p.Samples[i], true
		}
	}
	return Sample{}, false
}

func (p PointResult) okCount() int {
	n := 0
	for _, s := range p.Samples {
		if s.Outcome.OK() {
			n++
		}
	}
	return n
}

func hexWords(w []uint16) string {
	parts := make([]string, len(w))
	for i, x := range w {
		parts[i] = fmt.Sprintf("%04X", x)
	}
	return strings.Join(parts, " ")
}

func decWords(w []uint16) string {
	parts := make([]string, len(w))
	for i, x := range w {
		parts[i] = strconv.Itoa(int(x))
	}
	return strings.Join(parts, " ")
}

func ms(d time.Duration) string { return strconv.FormatInt(d.Milliseconds(), 10) }

// notes lists facts about a point that need no judgement.
func (p PointResult) notes() []string {
	var n []string
	if p.Tag.Verify {
		n = append(n, "verify: true")
	}
	if p.Tag.Counter {
		n = append(n, "counter")
	}
	if p.Tag.Note != "" {
		n = append(n, "template note: "+p.Tag.Note)
	}
	s := p.lastTried()
	if s.Outcome.Detail != "" {
		n = append(n, s.Outcome.Detail)
	}
	if g, ok := p.lastGood(); ok {
		if g.Decoded.Reason != "" {
			n = append(n, g.Decoded.Reason)
		}
		if g.Decoded.Lead != nil && g.Decoded.Text != "" {
			if *g.Decoded.Lead {
				n = append(n, "pf leading")
			} else {
				n = append(n, "pf lagging or unity")
			}
		}
	}
	if len(p.Samples) > 1 {
		if lo, hi, ok := p.valueRange(); ok {
			n = append(n, fmt.Sprintf("value range over samples: %s .. %s", lo, hi))
		}
	}
	return n
}

func (p PointResult) valueRange() (lo, hi string, ok bool) {
	var vals []float64
	byText := map[float64]string{}
	for _, s := range p.Samples {
		if s.Decoded != nil && s.Decoded.Float != nil {
			v := *s.Decoded.Float
			vals = append(vals, v)
			byText[v] = s.Decoded.Text
		}
	}
	if len(vals) < 2 {
		return "", "", false
	}
	sort.Float64s(vals)
	return byText[vals[0]], byText[vals[len(vals)-1]], true
}

func cell(s string) string {
	s = strings.ReplaceAll(s, "|", "/")
	return strings.ReplaceAll(strings.ReplaceAll(s, "\r", " "), "\n", " ")
}

// WriteMarkdown writes the report as Markdown, ready to save or attach.
func (r *Report) WriteMarkdown(w io.Writer) error {
	f, tpl := r.Facts, r.Template
	ew := &errWriter{w: w}
	p := ew.printf
	p("# Commissioning report: %s\n\n", cell(f.DeviceID))
	vd := Judge(r)
	if line := vd.MissingLine(); line != "" {
		p("**%s**\n\n", cell(line))
	}
	p("Read-only: only Modbus read function codes 3 and 4 were sent. Nothing was written to the meter.\n\n")

	p("## Connection facts\n\n| Item | Value |\n|---|---|\n")
	row := func(k, v string) { p("| %s | %s |\n", k, cell(v)) }
	dev := f.DeviceID
	if f.DeviceName != "" {
		dev += " (" + f.DeviceName + ")"
	}
	site := f.SiteName
	if site == "" {
		site = "____________" // no config read: write it in
	}
	row("Site", site)
	row("Device", dev)
	row("Template", fmt.Sprintf("%s (%s %s), word order %s, addressing %s", tpl.Template, tpl.Vendor, tpl.Model, tpl.WordOrder, tpl.Addressing))
	row("Connection", fmt.Sprintf("%s: %s %s", f.ConnID, f.ConnType, f.Endpoint))
	row("Unit id", strconv.Itoa(int(f.UnitID)))
	row("Request timeout / retries / inter-request delay", fmt.Sprintf("%s / %d / %s", f.Timeout, f.Retries, f.Delay))
	row("Started (UTC)", r.Started.Format(time.RFC3339))
	row("Finished (UTC)", r.Finished.Format(time.RFC3339))
	row("Samples per point", fmt.Sprintf("%d (interval %s)", f.Samples, f.Interval))
	row("Requests sent (retries included)", strconv.Itoa(r.Stats.Attempts))
	row("Retries used", strconv.Itoa(r.Stats.RetriesUsed))
	if r.Stats.RespN > 0 {
		row("Response time min / average / max", fmt.Sprintf("%s / %s / %s ms", ms(r.Stats.RespMin), ms(r.Stats.RespAvg()), ms(r.Stats.RespMax)))
	} else {
		row("Response time", "no answer received")
	}
	row("Failed reads", fmt.Sprintf("timeout %d, connection error %d, bad CRC %d, exception %d, invalid request %d",
		r.Stats.Timeouts, r.Stats.ConnErrors, r.Stats.CRCErrors, r.Stats.Exceptions, r.Stats.Invalid))
	row("Collector", f.Version+" "+f.Platform)

	var readOK, readFail, skipped, bad int
	for _, pt := range r.Points {
		s := pt.lastTried()
		switch {
		case s.Outcome.Class == ClassSkipped:
			skipped++
		case pt.okCount() == len(pt.Samples):
			readOK++
		default:
			readFail++
		}
		if g, ok := pt.lastGood(); ok && g.Decoded.Quality != model.QualityGood.String() {
			bad++
		}
	}
	p("\n## Summary\n\n")
	p("- Points in the template: %d\n- Read OK in every sample: %d\n- Read failed (any sample): %d\n- Not requested (stopped early): %d\n- Read OK but decoder says not good (sentinel, NaN, or outside the template's own range): %d\n",
		len(r.Points), readOK, readFail, skipped, bad)
	var failedBlocks []string
	for _, b := range r.Blocks {
		if !b.Outcome.OK() {
			failedBlocks = append(failedBlocks, b.Block.Name+": "+b.Outcome.Reason())
		}
	}
	p("- Block reads failed: %d of %d", len(failedBlocks), len(r.Blocks))
	if len(failedBlocks) > 0 {
		p(" (%s)", cell(strings.Join(failedBlocks, "; ")))
	}
	p("\n")
	if line := vd.NoValueLine(); line != "" {
		p("- %s\n", cell(line))
	}
	if r.StoppedEarly {
		p("- Stopped early after %d communication failures in a row (the meter is not answering). Last failure: %s\n", f.MaxCommFailures, cell(r.StopReason))
	}
	if len(failedBlocks) > 0 || !r.AllReadsOK() {
		p("- Exit code of this command is 1 because at least one block or point read failed.\n")
	}
	p("- Result: **%s** (%d point(s) failed or impossible, %d required check(s) not checked or not verified)\n", strings.ToUpper(string(vd.Overall)), vd.Failed, vd.NotChecked())
	if vd.Overall == StatusIncomplete {
		p("  - INCOMPLETE: nothing failed, but at least one required check was not checked or not verified (see the table below). It is not a pass.\n")
	}
	for _, why := range vd.Reasons {
		p("  - %s\n", cell(why))
	}

	p("\n## Pass/fail checks\n\nLimits are the owner's (answer 126); a check that needs a site input that was not given is not run, and is never counted as a pass. Optional checks (power quality) are shown but never change the result.\n\n| Check | Counts | Limit | Result | Detail |\n|---|---|---|---|---|\n")
	for _, c := range vd.Checks {
		counts := "required"
		if c.Optional {
			counts = "optional"
		}
		p("| %s | %s | %s | %s | %s |\n", cell(c.Name), counts, cell(c.Limit), resultText(c.Result), cell(dash(c.Detail)))
	}

	// Always printed: what has no register is written in by hand (answer 132).
	{
		p("\n## Meter identity (serial number, CT/PT ratios, wiring mode, model, firmware)\n\nCompare each value read with the meter's screen, and write in the others.\n\n| Item | Register | Raw hex | Value | Unit | Read | Written from the meter |\n|---|---|---|---|---|---|---|\n")
		read := map[string]bool{}
		for _, it := range r.Identity {
			read[it.Tag.Key] = true
			s := it.lastTried()
			show := s
			if g, ok := it.lastGood(); ok {
				show = g
			}
			value := "-"
			if show.Decoded != nil {
				value = dash(show.Decoded.Text)
			}
			p("| %s | %d | %s | %s | %s | %s |  |\n", cell(it.Label), it.Tag.Addr, dash(hexWords(show.Words)), cell(value), cell(it.Tag.Unit), cell(s.Outcome.Code()))
		}
		for _, w := range identityWriteIns {
			if !read[w.key] {
				p("| %s | - | - | - | - | - |  |\n", w.label)
			}
		}
	}

	p("\n## Points\n\n")
	p("Value is decoded with the template. Result and limit come from the pass/fail checks above. The column Value on meter screen is for the engineer to fill in by hand.\n\n")
	p("| Point | Register | Raw hex | Raw dec | Value | Unit | Value on meter screen | Result | Limit | Scale | Read | Quality | Reads OK | Response ms | Tries | Time (UTC) | Notes |\n")
	p("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n")
	for _, pt := range r.Points {
		s := pt.lastTried()
		show := s
		if g, ok := pt.lastGood(); ok {
			show = g
		}
		quality, value := "-", "-"
		if show.Decoded != nil {
			quality = show.Decoded.Quality
			value = dash(show.Decoded.Text)
		}
		pv := vd.Points[pt.Tag.Key]
		result := resultText(pv.Status)
		if pv.Detail != "" {
			result += ": " + pv.Detail
		}
		p("| %s | %d | %s | %s | %s | %s |  | %s | %s | %s | %s | %s | %d/%d | %s | %d | %s | %s |\n",
			cell(pt.Tag.Key), pt.Tag.Addr, dash(hexWords(show.Words)), dash(decWords(show.Words)),
			cell(value), cell(pt.Tag.Unit), cell(result), cell(dash(pv.Limit)), strconv.FormatFloat(ScaleOf(pt.Tag), 'g', -1, 64),
			cell(s.Outcome.Code()), quality, pt.okCount(), len(pt.Samples), ms(s.Outcome.Elapsed), s.Outcome.Attempts,
			s.Outcome.At.Format("15:04:05.000"), cell(strings.Join(pt.notes(), "; ")))
	}

	p("\n## Blocks as the collector reads them\n\n| Block | Function | Start register | Count | Read | Response ms | Tries |\n|---|---|---|---|---|---|---|\n")
	for _, b := range r.Blocks {
		p("| %s | %d | %d | %d | %s | %s | %d |\n", cell(b.Block.Name), b.Block.Function, b.Block.Start, b.Block.Count,
			cell(b.Outcome.Code()), ms(b.Outcome.Elapsed), b.Outcome.Attempts)
	}

	p("\nA block that gets exception 02 is split by the collector while polling; the table shows the single request.\n")
	p("\n## Not decided by this report\n\n")
	p("- Whether the serial number, CT/PT ratios and wiring mode are correct is for the engineer to confirm against the meter screen and the site drawing.\n")
	p("- Faults that can pass every check above, so look for them by hand:\n")
	p("  - a kWh counter that stands still, has the wrong scale, or counts in 'received' instead of 'delivered' (compare it with the meter screen, twice, under load);\n")
	p("  - all three CTs moved by one phase (the L1 CT on L2, and so on);\n")
	p("  - a kW scale 1000 times too high;\n")
	p("  - a total kW that does not fit the three phases;\n")
	p("  - a current far above the CT primary;\n")
	p("  - a very small kW, close to but not exactly zero;\n")
	p("  - a wiring mode code that is not in the maker's list.\n")
	p("- A 3-wire meter that gives no phase-to-neutral values can never reach PASS.\n")
	p("- Whether the template's verify: true flags can be cleared. That is a sign-off decision.\n")
	// This tool reads no database, so the engineer writes the setting in.
	p("\n%s\n", maxKWLine)
	p("\n## Sign-off\n\n| Role | Name | Signature | Date |\n|---|---|---|---|\n")
	p("| %s | %s |  |  |\n| %s | %s |  |  |\n", cell(signoffRole(f.EngineerRole, "Engineer")), cell(f.Engineer),
		cell(signoffRole(f.ClientRepRole, "Client representative")), cell(f.ClientRep))
	return ew.err
}

func dash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}

// WriteCSV writes one row per point per sample.
func (r *Report) WriteCSV(w io.Writer) error {
	cw := csv.NewWriter(w)
	if err := cw.Write([]string{"device", "point", "sample", "time_utc", "register", "wire_address", "function", "type",
		"raw_hex", "raw_dec", "value", "unit", "scale", "read", "exception_code", "quality", "reason",
		"response_ms", "attempts", "verify", "counter"}); err != nil {
		return err
	}
	for _, pt := range r.Points {
		for i, s := range pt.Samples {
			q, val, reason := "", "", ""
			if s.Decoded != nil {
				q, val, reason = s.Decoded.Quality, s.Decoded.Text, s.Decoded.Reason
			}
			exc := ""
			if s.Outcome.Class == ClassException {
				exc = fmt.Sprintf("0x%02X", s.Outcome.Exception)
			}
			if err := cw.Write([]string{r.Facts.DeviceID, pt.Tag.Key, strconv.Itoa(i + 1), s.Outcome.At.Format(time.RFC3339Nano),
				strconv.Itoa(pt.Tag.Addr), strconv.Itoa(int(pt.Wire)), strconv.Itoa(pt.FC), string(pt.Tag.Type),
				hexWords(s.Words), decWords(s.Words), val, pt.Tag.Unit, strconv.FormatFloat(ScaleOf(pt.Tag), 'g', -1, 64),
				s.Outcome.Class, exc, q, reason, ms(s.Outcome.Elapsed), strconv.Itoa(s.Outcome.Attempts),
				strconv.FormatBool(pt.Tag.Verify), strconv.FormatBool(pt.Tag.Counter)}); err != nil {
				return err
			}
		}
	}
	cw.Flush()
	return cw.Error()
}

// AllReadsOK reports whether every block and every sample of every point was read.
func (r *Report) AllReadsOK() bool {
	for _, b := range r.Blocks {
		if !b.Outcome.OK() {
			return false
		}
	}
	for _, pt := range append(append([]PointResult{}, r.Points...), r.Identity...) {
		if pt.okCount() != len(pt.Samples) {
			return false
		}
	}
	return true
}

// resultText is the word printed for a status ("NOT CHECKED", not "NOT_CHECKED").
// The PDF and Excel files use the same words.
func resultText(s Status) string {
	switch s {
	case StatusWarn:
		return "WARNING"
	case StatusImpossible:
		return "IMPOSSIBLE VALUE"
	}
	return strings.ToUpper(strings.ReplaceAll(string(s), "_", " "))
}
