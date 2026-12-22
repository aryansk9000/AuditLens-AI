"""
benford.py - Benford's law test on invoice amounts (Phase 5).

In many natural financial datasets the FIRST digit of amounts is not uniform:
"1" leads about 30.1 % of the time, "9" only 4.6 %   (P(d) = log10(1 + 1/d)).
Invented or manipulated amounts often break this pattern.

Two measures:
  * Mean absolute deviation (MAD) with Nigrini's first-digit limits:
        <= 0.006 close conformity, <= 0.012 acceptable, <= 0.015 marginal, above = nonconformity
  * Chi-square goodness of fit (SciPy), with its p-value.
Benford is a screening tool: it needs many amounts (100+ is a common minimum) spanning
several orders of magnitude, and it never proves fraud on its own.
"""
import math

import numpy as np
from scipy import stats

EXPECTED = [math.log10(1 + 1 / digit) for digit in range(1, 10)]
MIN_AMOUNTS = 50
RELIABLE_AMOUNTS = 100


def first_digit(value):
    value = abs(float(value))
    if not math.isfinite(value) or value < 1e-9:
        return None
    return int(f"{value:e}"[0])


def benford_test(amounts):
    digits = [d for d in (first_digit(a) for a in amounts if a is not None and not (isinstance(a, float) and math.isnan(a))) if d]
    n = len(digits)
    result = {"n": n, "min_required": MIN_AMOUNTS, "expected_pct": [round(100 * p, 2) for p in EXPECTED]}
    if n < MIN_AMOUNTS:
        result.update(status="too_few", verdict=f"Only {n} amounts: Benford's law needs at least {MIN_AMOUNTS} (ideally {RELIABLE_AMOUNTS}+).",
                      observed=[digits.count(d) for d in range(1, 10)], observed_pct=None, mad=None, chi_square=None, p_value=None)
        return result
    observed = np.array([digits.count(d) for d in range(1, 10)], dtype=float)
    share = observed / n
    mad = float(np.mean(np.abs(share - np.array(EXPECTED))))
    chi, p_value = stats.chisquare(observed, f_exp=np.array(EXPECTED) * n)
    conformity = ("close conformity" if mad <= 0.006 else "acceptable conformity" if mad <= 0.012
                  else "marginal conformity" if mad <= 0.015 else "nonconformity")
    worst = int(np.argmax(np.abs(share - np.array(EXPECTED)))) + 1
    result.update(
        status="ok" if n >= RELIABLE_AMOUNTS else "indicative",
        observed=[int(x) for x in observed], observed_pct=[round(100 * x, 2) for x in share],
        mad=round(mad, 5), conformity=conformity, chi_square=round(float(chi), 3), p_value=round(float(p_value), 5),
        largest_gap_digit=worst,
        verdict=(f"First digits show {conformity} with Benford's law (MAD {mad:.4f}, chi-square p = {p_value:.3g})."
                 + (f" Digit {worst} differs most." if conformity in ("marginal conformity", "nonconformity") else "")
                 + ("" if n >= RELIABLE_AMOUNTS else f" With {n} amounts this is indicative only.")),
    )
    return result
