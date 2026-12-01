# Reference implementation (v11)

Frozen copy of the v11 headers (`include/hanacx/**`, without `oboe_sink.hpp`) in namespace `hanacx_v11`.
It exists only for tests: every upgraded module is compared against it ("parity tests") and `bench_modules`
measures the speed-up against it. Do not edit and do not ship it in the app.
Include path: `-Itests/reference`, headers as `"hanacx_v11/dsp.hpp"` etc.
