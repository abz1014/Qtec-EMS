package commission

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"text/tabwriter"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// MaxRequestRegisters is the Modbus protocol limit for one read request.
const MaxRequestRegisters = 125

// MaxDumpRegisters is the most registers one dump may read (owner answer 127).
const MaxDumpRegisters = 2000

// DumpRequest describes the raw register range to read.
type DumpRequest struct {
	FC         driver.FunctionCode
	Start      int // register number in the Addressing numbering
	Count      int
	Addressing config.Addressing
	// MaxBlock is the largest request in registers (the template's max_block,
	// at most 125); 0 means 125.
	MaxBlock int
}

// DumpRow is one register of a dump.
type DumpRow struct {
	Reg     int     `json:"register"`
	Wire    uint16  `json:"wire_address"`
	Read    string  `json:"read"`
	Word    *uint16 `json:"word,omitempty"`
	Hex     string  `json:"hex"`
	Dec     string  `json:"dec"`
	Point   string  `json:"point,omitempty"`
	Value   string  `json:"value,omitempty"`
	Unit    string  `json:"unit,omitempty"`
	Quality string  `json:"quality,omitempty"`
	Reason  string  `json:"reason,omitempty"`
}

// DumpResult is a finished dump.
type DumpResult struct {
	Device      string    `json:"device,omitempty"`
	Unit        uint8     `json:"unit_id"`
	FC          int       `json:"function_code"`
	Addressing  string    `json:"addressing"`
	WordOrder   string    `json:"word_order,omitempty"`
	Template    string    `json:"template,omitempty"`
	Start       int       `json:"start"`
	Count       int       `json:"count"`
	Rows        []DumpRow `json:"rows"`
	Stats       Stats     `json:"-"`
	Requests    int       `json:"requests"`
	RetriesUsed int       `json:"retries_used"`
	Skipped     bool      `json:"stopped_after_comm_failures"`
	StopReason  string    `json:"last_comm_failure,omitempty"`
}

// Dump reads the range with read function codes only and decodes the template
// points that lie fully inside what was read. tpl may be nil (no decoding).
// A request that gets exception 02 (illegal data address) is halved until the
// readable registers are told apart from the unreadable ones.
func Dump(ctx context.Context, q *Requester, tpl *config.Template, req DumpRequest) (*DumpResult, error) {
	if !req.FC.Valid() {
		return nil, fmt.Errorf("function code %d is not allowed (read-only: only 3 and 4)", req.FC)
	}
	if req.Count < 1 {
		return nil, fmt.Errorf("count must be at least 1 (got %d)", req.Count)
	}
	if req.Addressing != config.OneBased && req.Addressing != config.ZeroBased {
		return nil, fmt.Errorf("addressing must be %s or %s", config.OneBased, config.ZeroBased)
	}
	if req.Count > MaxDumpRegisters {
		return nil, fmt.Errorf("a dump reads at most %d registers (asked for %d); dump in several parts", MaxDumpRegisters, req.Count)
	}
	first, err := WireAddr(req.Addressing, req.Start)
	if err != nil {
		return nil, err
	}
	if int(first)+req.Count > 0x10000 {
		return nil, fmt.Errorf("range of %d registers from %d runs past the end of the address space", req.Count, req.Start)
	}
	maxBlock := req.MaxBlock
	if maxBlock <= 0 || maxBlock > MaxRequestRegisters {
		maxBlock = MaxRequestRegisters
	}

	rows := make([]DumpRow, req.Count)
	for i := range rows {
		w := first + uint16(i)
		rows[i] = DumpRow{Reg: RegFromWire(req.Addressing, int(w)), Wire: w, Read: ClassSkipped, Hex: "----", Dec: "-"}
	}

	var span func(off, n int)
	span = func(off, n int) {
		words, out := q.Read(ctx, req.FC, rows[off].Wire, uint16(n))
		if out.OK() {
			for i, w := range words {
				w := w
				rows[off+i].Read, rows[off+i].Word = ClassOK, &w
				rows[off+i].Hex, rows[off+i].Dec = fmt.Sprintf("0x%04X", w), strconv.Itoa(int(w))
			}
			return
		}
		if out.Class == ClassException && out.Exception == 0x02 && n > 1 {
			half := n / 2
			span(off, half)
			span(off+half, n-half)
			return
		}
		for i := 0; i < n; i++ {
			rows[off+i].Read = out.Code()
			rows[off+i].Reason = out.Detail
		}
	}
	for off := 0; off < req.Count; off += maxBlock {
		n := min(maxBlock, req.Count-off)
		span(off, n)
	}

	res := &DumpResult{
		Unit: q.Unit, FC: int(req.FC), Addressing: string(req.Addressing),
		Start: req.Start, Count: req.Count, Rows: rows, Stats: q.Stats,
		Requests: q.Stats.Attempts, RetriesUsed: q.Stats.RetriesUsed,
	}
	res.Skipped = res.skippedRows() > 0
	if q.Tripped() {
		res.StopReason = q.LastFailure.Reason()
	}
	if tpl != nil {
		res.Template, res.WordOrder = tpl.Template, string(tpl.WordOrder)
		annotate(res, tpl, first)
	}
	return res, nil
}

// annotate adds the decoded template points to the rows.
func annotate(res *DumpResult, tpl *config.Template, first uint16) {
	for _, t := range tpl.Tags {
		blk := tpl.Block(t.Block)
		if blk == nil || blk.Function != res.FC {
			continue
		}
		w, err := WireAddr(tpl.Addressing, t.Addr)
		if err != nil || int(w) < int(first) {
			continue
		}
		off, n := int(w)-int(first), t.Words()
		if off+n > len(res.Rows) {
			continue
		}
		words := make([]uint16, 0, n)
		for i := 0; i < n; i++ {
			r := res.Rows[off+i]
			if r.Word == nil {
				break
			}
			words = append(words, *r.Word)
		}
		for i := 0; i < n; i++ {
			if n > 1 {
				res.Rows[off+i].Point = fmt.Sprintf("%s (word %d/%d)", t.Key, i+1, n)
			} else {
				res.Rows[off+i].Point = t.Key
			}
		}
		if len(words) != n {
			continue
		}
		d := DecodeTag(t, words, tpl.WordOrder)
		r := &res.Rows[off]
		r.Value, r.Unit, r.Quality, r.Reason = d.Text, t.Unit, d.Quality, d.Reason
		if d.Lead != nil && d.Text != "" {
			if *d.Lead {
				r.Value += " lead"
			} else {
				r.Value += " lag"
			}
		}
	}
}

// skippedRows counts rows that were not requested because the run stopped early.
func (d *DumpResult) skippedRows() int {
	n := 0
	for _, r := range d.Rows {
		if r.Read == ClassSkipped {
			n++
		}
	}
	return n
}

// WriteTable prints the dump as a readable table.
func (d *DumpResult) WriteTable(w io.Writer) error {
	ew := &errWriter{w: w}
	ew.printf("Raw register dump (read-only): unit %d, function %d, %d register(s) from %d (%s)\n",
		d.Unit, d.FC, d.Count, d.Start, d.Addressing)
	if d.Template != "" {
		ew.printf("Template %s, word order %s\n", d.Template, d.WordOrder)
	}
	ew.printf("Requests sent %d, retries used %d\n\n", d.Requests, d.RetriesUsed)
	tw := tabwriter.NewWriter(ew, 0, 0, 2, ' ', 0)
	tr := &errWriter{w: tw}
	tr.printf("REG\tWIRE\tHEX\tDEC\tPOINT\tVALUE\tUNIT\tREAD\tNOTE\n")
	for _, r := range d.Rows {
		tr.printf("%d\t%d\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n",
			r.Reg, r.Wire, r.Hex, r.Dec, r.Point, r.Value, r.Unit, r.Read, noteOf(r))
	}
	if err := tw.Flush(); err != nil && ew.err == nil {
		ew.err = err
	}
	if n := d.skippedRows(); n > 0 {
		ew.printf("\nStopped early: too many communication failures in a row; %d row(s) marked skipped were not requested.\n", n)
		if d.StopReason != "" {
			ew.printf("Last failure: %s\n", d.StopReason)
		}
	}
	if tr.err != nil && ew.err == nil {
		return tr.err
	}
	return ew.err
}

func noteOf(r DumpRow) string {
	if r.Quality != "" && r.Quality != model.QualityGood.String() {
		if r.Reason != "" {
			return r.Quality + ": " + r.Reason
		}
		return r.Quality
	}
	return r.Reason
}

// WriteCSV writes one row per register.
func (d *DumpResult) WriteCSV(w io.Writer) error {
	cw := csv.NewWriter(w)
	if err := cw.Write([]string{"register", "wire_address", "hex", "dec", "point", "value", "unit", "read", "quality", "reason"}); err != nil {
		return err
	}
	for _, r := range d.Rows {
		if err := cw.Write([]string{strconv.Itoa(r.Reg), strconv.Itoa(int(r.Wire)), r.Hex, r.Dec, r.Point, r.Value, r.Unit, r.Read, r.Quality, r.Reason}); err != nil {
			return err
		}
	}
	cw.Flush()
	return cw.Error()
}

// WriteJSON writes the whole dump as JSON.
func (d *DumpResult) WriteJSON(w io.Writer) error {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(d)
}
