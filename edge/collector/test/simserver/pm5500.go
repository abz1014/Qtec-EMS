package simserver

import "math"

func float32bits(v float32) uint32 { return math.Float32bits(v) }

// LoadPM5500Defaults sets the PM5500 register tags of the template (1-based register numbers) to plausible values on unit.
func LoadPM5500Defaults(s *Server, unit uint8) {
	f := func(reg uint16, v float32) { s.SetFloat32(unit, reg, v) }
	// Currents (A)
	f(3000, 10)
	f(3002, 10)
	f(3004, 10)
	f(3006, 0.5)
	f(3010, 10)
	// Voltage L-L (V)
	f(3020, 400)
	f(3022, 400)
	f(3024, 400)
	f(3026, 400)
	// Voltage L-N (V)
	f(3028, 230)
	f(3030, 230)
	f(3032, 230)
	f(3036, 230)
	// Active power per phase and total (kW)
	f(3054, 2)
	f(3056, 2)
	f(3058, 2)
	f(3060, 6)
	// Reactive (kVAR), apparent (kVA), power factor, frequency
	f(3068, 1.5)
	f(3076, 6.5)
	f(3084, 0.92)
	f(3110, 50)
	// Energy counters (INT64: Wh / VARh)
	s.SetInt64(unit, 3204, 1234567)
	s.SetInt64(unit, 3208, 1000)
	s.SetInt64(unit, 3220, 345678)
	s.SetInt64(unit, 3224, 2000)
	s.SetInt64(unit, 3236, 1500000) // apparent energy delivered (VAh)
	s.SetInt64(unit, 3240, 1100)    // apparent energy received
	s.SetInt64(unit, 3244, 1501100) // delivered + received
	s.SetInt64(unit, 3248, 1498900) // delivered - received
	// Demand (kW): present, peak
	f(3766, 6)
	f(3770, 12)
	// THD (%): current A/B/C/N, voltage L-L A-B/B-C/C-A and average, voltage
	// L-N A-N/B-N/C-N and average (register list 21300-21338)
	f(21300, 8)
	f(21302, 8)
	f(21304, 8)
	f(21306, 3)
	f(21322, 2.5)
	f(21324, 2.5)
	f(21326, 2.5)
	f(21328, 2.5)
	f(21330, 2)
	f(21332, 2)
	f(21334, 2)
	f(21338, 2)
}
