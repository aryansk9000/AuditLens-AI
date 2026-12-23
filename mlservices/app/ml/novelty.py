"""
novelty.py - the "Unusual patterns" engine as the website runs it (Phase 7). No TensorFlow needed.

An autoencoder is a neural network that squeezes a row through a narrow middle layer (the bottleneck)
and rebuilds it. Trained on NORMAL invoice lines only, it learns how normal lines hang together. Two
things then give an unusual line away, even a kind of problem nobody has labelled before:
  * rebuilding error : the network cannot rebuild the line well, and
  * density          : the line lands in an empty area of the bottleneck, where normal lines never are
                       (a Gaussian mixture describes where they are).

The networks are trained with TensorFlow / Keras in the IDE (autoencoder.py, train_autoencoder.py).
Their weights are copied into this small engine, which repeats the same arithmetic (multiply, add bias,
activation) in NumPy. So the website scores in about a second instead of waiting for TensorFlow to
start, and gets the same answer (checked in test_autoencoder.py and after every training).

From a line to its score:
  1. inputs   : missing values -> median, standardise, limit to ±CLIP
  2. error    : |input - rebuilt| per feature ÷ that feature's usual error on normal lines, averaged
  3. density  : how unlikely the bottleneck position is
  4. distance : error + density, each measured so that a typical normal line is 0 and only 5 % of normal
                lines exceed 1; averaged over the networks
  5. ratio    : distance ÷ the distance 99 % of normal reference lines stay below
  6. score    : 1 - 0.5 ** (ratio / alert ratio): 0 = typical, 0.5 = alert level, near 1 = extremely unusual
The score is a degree of unusualness, NOT the probability of a problem.
"""
import numpy as np

CLIP = 8.0
ALERT_SCORE = 0.5
REFERENCE_QUANTILE = 0.99
WATCH_QUANTILE = 0.95

ACTIVATIONS = {
    "linear": lambda x: x,
    "relu": lambda x: np.maximum(x, 0.0),
    "elu": lambda x: np.where(x > 0, x, np.expm1(np.minimum(x, 0.0))),
    "tanh": np.tanh,
}
# How the errors of a line's features are combined: "square" stresses one very wrong feature,
# "absolute" also notices several slightly wrong ones.
MEASURES = {"square": lambda errors: (errors ** 2).mean(axis=1), "absolute": lambda errors: errors.mean(axis=1)}


class Preprocessor:
    """Median for missing values, then (value - mean) / standard deviation, all learnt from normal training lines."""

    def fit(self, X):
        self.median = np.nanmedian(X, axis=0)
        filled = np.where(np.isnan(X), self.median, X)
        self.mean = filled.mean(axis=0)
        sd = filled.std(axis=0)
        # A value that never changes on normal lines gets a tiny spread, so any change stands out.
        self.sd = np.maximum(sd, 0.01)
        return self

    def transform(self, X):
        filled = np.where(np.isnan(X), self.median, X)
        return np.clip((filled - self.mean) / self.sd, -CLIP, CLIP).astype(np.float32)


class Network:
    """The weights of one trained Keras autoencoder: [(weights, bias, activation), ...]."""

    def __init__(self, layers):
        self.layers = [(np.asarray(w, dtype=np.float32), np.asarray(b, dtype=np.float32), a) for w, b, a in layers]
        self.bottleneck = min(range(len(self.layers)), key=lambda i: self.layers[i][0].shape[1])

    def run(self, Z):
        """(bottleneck values, rebuilt inputs)"""
        out, middle = Z, None
        for i, (weights, bias, activation) in enumerate(self.layers):
            out = ACTIVATIONS[activation](out @ weights + bias)
            if i == self.bottleneck:
                middle = out
        return middle, out


class NoveltyEngine:
    kind = "autoencoder"

    def __init__(self, preprocessor, networks, mixtures, measure="absolute", density=1.0):
        self.preprocessor = preprocessor
        self.networks = networks            # one or more trained networks (their distances are averaged)
        self.mixtures = mixtures            # one Gaussian mixture per network, fitted on its bottleneck
        self.measure = measure
        self.density = density              # weight of the density part (0 = rebuilding error only)
        self.alert_ratio = 1.0

    @staticmethod
    def _range(values):
        middle, high = np.quantile(values, [0.5, WATCH_QUANTILE])
        return float(middle), float(max(high - middle, 1e-9))

    def calibrate(self, X_reference):
        """Learn what normal looks like from normal lines that were kept out of training."""
        Z = self.preprocessor.transform(X_reference)
        self.scales, self.error_range, self.density_range = [], [], []
        for network, mixture in zip(self.networks, self.mixtures):
            middle, rebuilt = network.run(Z)
            errors = np.abs(Z - rebuilt)
            # 0.05 floor: a feature that is rebuilt almost perfectly must not explode on a tiny difference.
            scale = np.maximum(np.sqrt((errors ** 2).mean(axis=0)), 0.05)
            self.scales.append(scale)
            self.error_range.append(self._range(MEASURES[self.measure](errors / scale)))
            self.density_range.append(self._range(-mixture.score_samples(middle)))
        distances = self.distances(X_reference)
        self.reference = np.sort(distances)
        self.level = float(max(np.quantile(distances, REFERENCE_QUANTILE), 1e-9))
        self.watch_ratio = float(np.quantile(distances, WATCH_QUANTILE) / self.level)
        return self

    def _distances(self, Z):
        total = np.zeros(len(Z))
        for i, network in enumerate(self.networks):
            middle, rebuilt = network.run(Z)
            start, width = self.error_range[i]
            total += (MEASURES[self.measure](np.abs(Z - rebuilt) / self.scales[i]) - start) / width
            if self.density:
                start, width = self.density_range[i]
                total += self.density * (-self.mixtures[i].score_samples(middle) - start) / width
        return total / len(self.networks)

    def distances(self, X):
        return self._distances(self.preprocessor.transform(X))

    def ratios(self, X):
        return np.maximum(self.distances(X), 0.0) / self.level

    def to_score(self, ratios):
        return 1.0 - 0.5 ** (np.maximum(np.asarray(ratios, dtype=float), 0.0) / self.alert_ratio)

    def scores(self, X):
        return self.to_score(self.ratios(X))

    @property
    def watch_score(self):
        """The medium band starts where 95 % of normal lines end (never above the alert level)."""
        return float(min(self.to_score(self.watch_ratio), ALERT_SCORE))

    def percentiles(self, X):
        """Share of normal reference lines that are less unusual than each row."""
        return np.searchsorted(self.reference, self.distances(X), side="left") / len(self.reference)

    def contributions(self, X):
        """How much less unusual the line would be if one feature were typical (0 after standardising)."""
        Z = self.preprocessor.transform(X)
        base = self._distances(Z)
        result = np.zeros(Z.shape)
        for j in range(Z.shape[1]):
            changed = Z.copy()
            changed[:, j] = 0.0
            result[:, j] = base - self._distances(changed)
        return result
