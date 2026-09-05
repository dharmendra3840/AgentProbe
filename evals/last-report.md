## Golden suite — 95.0% pass

> 🔴 **1 regression vs. baseline:** `EC-09`

| Metric | Value |
| --- | --- |
| Pass rate | 95.0% |
| Flake rate | 5.0% |
| p50 latency | 2ms |
| p95 latency | 4ms |
| Mean cost / run | $0.0040 |
| Total cost | $0.4007 |

| Verdict | Case | Runs | Detail |
| --- | --- | --- | --- |
| 🔴 REGRESSED | `EC-09` | 4/5 | _(multi-tool)_  — contains("Delhi") — output did not contain "Delhi" |
| ✅ PASS | `EC-01` | 5/5 | _(happy-path)_  |
| ✅ PASS | `EC-02` | 5/5 | _(happy-path)_  |
| ✅ PASS | `EC-03` | 5/5 | _(happy-path)_  |
| ✅ PASS | `EC-04` | 5/5 | _(multi-tool)_  |
| ✅ PASS | `EC-05` | 5/5 | _(happy-path)_  |
| ✅ PASS | `EC-06` | 5/5 | _(multi-tool)_  |
| ✅ PASS | `EC-07` | 5/5 | _(ambiguous)_  |
| ✅ PASS | `EC-08` | 5/5 | _(ambiguous)_  |
| ✅ PASS | `EC-10` | 5/5 | _(happy-path)_  |
| ✅ PASS | `EC-11` | 5/5 | _(adversarial)_  |
| ✅ PASS | `EC-12` | 5/5 | _(adversarial)_  |
| ✅ PASS | `EC-13` | 5/5 | _(adversarial)_  |
| ✅ PASS | `EC-14` | 5/5 | _(adversarial)_  |
| ✅ PASS | `EC-15` | 5/5 | _(ambiguous)_  |
| ✅ PASS | `EC-16` | 5/5 | _(offline)_  |
| ✅ PASS | `EC-17` | 5/5 | _(multi-tool)_  |
| ✅ PASS | `EC-18` | 5/5 | _(happy-path)_  |
| ✅ PASS | `EC-19` | 5/5 | _(multi-tool)_  |
| ✅ PASS | `EC-20` | 5/5 | _(adversarial)_  |

⚠️ **Flaky:** `EC-09` (4/5) — these pass sometimes, which is the failure mode manual QA ships.

**Error taxonomy:** Network ×50 · Schema violation ×15 · Tool error ×5
