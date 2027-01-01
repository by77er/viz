// Prints test/canonical-numbers.json: numbers and how Prometheus writes them as the value of an
// `le` or `quantile` label. Prometheus is written in Go and uses strconv's shortest %g, with ".0"
// added when that has neither a point nor an exponent (OpenMetrics, "canonical numbers"). The
// edge's version of that rule (src/distribution.ts, canonicalNumber) is tested against this one.
//
//	go run scripts/canonical-numbers.go > test/canonical-numbers.json
package main

import (
	"fmt"
	"math"
	"math/rand"
	"strconv"
	"strings"
)

func canonical(v float64) string {
	if v == 0 {
		return "0.0"
	}
	s := strconv.FormatFloat(v, 'g', -1, 64)
	if !strings.ContainsAny(s, ".enN") {
		s += ".0"
	}
	return s
}

func main() {
	numbers := []float64{
		// The bounds an OpenTelemetry SDK uses by default, and those of the HTTP conventions.
		0, 5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000, 7500, 10000,
		0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 7.5,
		// Quantiles.
		0.9, 0.95, 0.99, 0.999, 0.9999,
		// Each side of where the exponent begins.
		0.0001, 0.00011, 0.00009999999999999999, 0.00001, 99999, 100000, 999999, 999999.5, 999999.9999999999, 1000000, 1000001, 1234567.5,
		// Sizes in bytes, and the ends of what a double can be.
		1024, 65536, 1048576, 1073741824, 1099511627776, 9007199254740991, 9007199254740992,
		math.MaxFloat64, math.SmallestNonzeroFloat64, 2.2250738585072014e-308, math.Copysign(0, -1),
		math.Inf(1), math.Inf(-1), math.NaN(),
	}
	for e := -12; e <= 24; e++ {
		p := math.Pow10(e)
		numbers = append(numbers, p, 2.5*p, -p)
	}
	r := rand.New(rand.NewSource(108))
	for i := 0; i < 150; i++ {
		numbers = append(numbers,
			math.Float64frombits(r.Uint64()&^(0x7ff<<52)|uint64(r.Intn(2046))<<52), // any finite double
			math.Round(r.Float64()*1e6)/math.Pow10(r.Intn(9)))                      // few digits, as people write bounds
	}
	fmt.Println("[")
	for i, v := range numbers {
		comma := ","
		if i == len(numbers)-1 {
			comma = ""
		}
		fmt.Printf("[\"%016x\", %q]%s\n", math.Float64bits(v), canonical(v), comma)
	}
	fmt.Println("]")
}
