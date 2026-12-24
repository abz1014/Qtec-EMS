package commission

import (
	"encoding/json"
	"io"
	"strings"
	"time"
)

// JSONSchemaVersion is the version of the JSON the commission command writes.
// The API's `commissioning render` command reads this document and makes the
// PDF and Excel files from it.
const JSONSchemaVersion = 1

type jsonDoc struct {
	SchemaVersion int           `json:"schemaVersion"`
	Device        jsonDevice    `json:"device"`
	Template      jsonTemplate  `json:"template"`
	Collector     jsonCollector `json:"collector"`
	StartedAt     string        `json:"startedAt"`
	FinishedAt    string        `json:"finishedAt"`
	Samples       int           `json:"samples"`
	Overall       string        `json:"overall"`
	Reasons       []string      `json:"reasons"`
	Missing       []string      `json:"missingRegisters"`
	NoValue       []string      `json:"noValue"`
	ReadsOK       bool          `json:"readsOk"`
	StoppedEarly  bool          `json:"stoppedEarly"`
	StopReason    string        `json:"stopReason"`
	Signoff       jsonSignoff   `json:"signoff"`
	Limits        jsonLimits    `json:"limits"`
	Checks        []jsonCheck   `json:"checks"`
	Identity      []jsonPoint   `json:"identity"`
	Points        []jsonPoint   `json:"points"`
	Blocks        []jsonBlock   `json:"blocks"`
}

type jsonDevice struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	SiteName       string `json:"siteName,omitempty"`
	UnitID         int    `json:"unitId"`
	Connection     string `json:"connection"`
	ConnectionType string `json:"connectionType"`
	Endpoint       string `json:"endpoint"`
}

type jsonTemplate struct {
	Name       string `json:"name"`
	Vendor     string `json:"vendor"`
	Model      string `json:"model"`
	WordOrder  string `json:"wordOrder"`
	Addressing string `json:"addressing"`
}

type jsonCollector struct {
	Version  string `json:"version"`
	Platform string `json:"platform"`
}

type jsonSignoff struct {
	Engineer      string `json:"engineer"`
	EngineerRole  string `json:"engineerRole"`
	ClientRep     string `json:"clientRep"`
	ClientRepRole string `json:"clientRepRole"`
}

type jsonLimits struct {
	NominalVoltageLN *float64 `json:"nominalVoltageLN"`
	NominalVoltageLL *float64 `json:"nominalVoltageLL"`
	Feeder           string   `json:"feeder"`
}

type jsonCheck struct {
	Name     string `json:"name"`
	Limit    string `json:"limit"`
	Result   string `json:"result"`
	Detail   string `json:"detail"`
	Optional bool   `json:"optional"`
}

type jsonPoint struct {
	Key       string   `json:"key"`
	Label     string   `json:"label"`
	Register  int      `json:"register"`
	RawHex    string   `json:"rawHex"`
	Value     *float64 `json:"value"`
	ValueText string   `json:"valueText"`
	Unit      string   `json:"unit"`
	Read      string   `json:"read"`
	Quality   string   `json:"quality"`
	OKSamples int      `json:"okSamples"`
	Samples   int      `json:"samples"`
	Result    string   `json:"result"`
	Limit     string   `json:"limit"`
	Detail    string   `json:"detail"`
	Verify    bool     `json:"verify"`
	Counter   bool     `json:"counter"`
}

type jsonBlock struct {
	Name     string `json:"name"`
	Function int    `json:"function"`
	Start    int    `json:"start"`
	Count    int    `json:"count"`
	Read     string `json:"read"`
}

func jsonPointOf(pt PointResult, pv PointVerdict) jsonPoint {
	s := pt.lastTried()
	show := s
	if g, ok := pt.lastGood(); ok {
		show = g
	}
	jp := jsonPoint{
		Key: pt.Tag.Key, Label: pt.Label, Register: pt.Tag.Addr, RawHex: hexWords(show.Words), Unit: pt.Tag.Unit,
		Read: s.Outcome.Code(), OKSamples: pt.okCount(), Samples: len(pt.Samples),
		Result: string(pv.Status), Limit: pv.Limit, Detail: pv.Detail,
		Verify: pt.Tag.Verify, Counter: pt.Tag.Counter,
	}
	if show.Decoded != nil {
		jp.Quality, jp.ValueText = show.Decoded.Quality, show.Decoded.Text
		if v, ok := valueOf(pt); ok {
			jp.Value = &v
		}
	}
	return jp
}

// WriteJSON writes the finished report, with its pass/fail result, as the JSON
// the API turns into the client's PDF and Excel files.
func (r *Report) WriteJSON(w io.Writer) error {
	vd := Judge(r)
	f, tpl := r.Facts, r.Template
	doc := jsonDoc{
		SchemaVersion: JSONSchemaVersion,
		Device:        jsonDevice{ID: f.DeviceID, Name: f.DeviceName, SiteName: f.SiteName, UnitID: int(f.UnitID), Connection: f.ConnID, ConnectionType: f.ConnType, Endpoint: f.Endpoint},
		Template:      jsonTemplate{Name: tpl.Template, Vendor: tpl.Vendor, Model: tpl.Model, WordOrder: string(tpl.WordOrder), Addressing: string(tpl.Addressing)},
		Collector:     jsonCollector{Version: f.Version, Platform: f.Platform},
		StartedAt:     r.Started.Format(time.RFC3339),
		FinishedAt:    r.Finished.Format(time.RFC3339),
		Samples:       f.Samples,
		Overall:       string(vd.Overall),
		Reasons:       append([]string{}, vd.Reasons...),
		Missing:       append([]string{}, vd.Missing...),
		NoValue:       append([]string{}, vd.NoValue...),
		ReadsOK:       r.AllReadsOK(),
		StoppedEarly:  r.StoppedEarly,
		StopReason:    r.StopReason,
		Signoff:       jsonSignoff{Engineer: f.Engineer, EngineerRole: f.EngineerRole, ClientRep: f.ClientRep, ClientRepRole: f.ClientRepRole},
		Limits:        jsonLimits{NominalVoltageLN: f.NominalLN, NominalVoltageLL: f.NominalLL, Feeder: f.Feeder},
		Checks:        []jsonCheck{},
		Identity:      []jsonPoint{},
		Points:        []jsonPoint{},
		Blocks:        []jsonBlock{},
	}
	for _, c := range vd.Checks {
		doc.Checks = append(doc.Checks, jsonCheck{Name: c.Name, Limit: c.Limit, Result: string(c.Result), Detail: c.Detail, Optional: c.Optional})
	}
	for _, it := range r.Identity {
		doc.Identity = append(doc.Identity, jsonPointOf(it, PointVerdict{Status: StatusInfo}))
	}
	for _, pt := range r.Points {
		doc.Points = append(doc.Points, jsonPointOf(pt, vd.Points[pt.Tag.Key]))
	}
	for _, b := range r.Blocks {
		doc.Blocks = append(doc.Blocks, jsonBlock{Name: b.Block.Name, Function: b.Block.Function, Start: b.Block.Start, Count: b.Block.Count, Read: strings.TrimSpace(b.Outcome.Code())})
	}
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(doc)
}
