"""
autoencoder.py - builds and trains the autoencoder networks with TensorFlow / Keras (Phase 7).

Used only in the IDE (train_autoencoder.py or notebooks/phase7_autoencoder.ipynb). TensorFlow is
imported inside the functions, so nothing the website runs ever loads it.
"""
import os
import random

import numpy as np
from sklearn.mixture import GaussianMixture

from app.ml.novelty import Network, NoveltyEngine, Preprocessor

REFERENCE_SHARE = 0.15          # normal lines kept out of training: early stopping + what "normal error" looks like


def tensorflow():
    os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
    os.environ.setdefault("TF_ENABLE_ONEDNN_OPTS", "0")          # same numbers on every run
    import tensorflow as tf
    tf.get_logger().setLevel("ERROR")
    return tf


# ----------------------------------------------------------------------------- settings to try

DEFAULT = {"hidden": [32, 16], "latent": 8, "activation": "tanh", "noise": 0.1, "dropout": 0.0, "l2": 1e-5,
           "learning_rate": 0.002, "batch_size": 256, "loss": "huber"}
CHOICES = {"hidden": [[16], [24], [32, 16], [48, 24], [64, 32], [64, 32, 16]], "latent": [3, 4, 5, 6, 8, 10],
           "activation": ["tanh", "elu", "relu"], "noise": [0.0, 0.05, 0.1, 0.2, 0.3], "dropout": [0.0, 0.0, 0.1],
           "l2": [0.0, 1e-6, 1e-5, 1e-4, 1e-3], "learning_rate": [0.0005, 0.001, 0.002, 0.004], "batch_size": [128, 256],
           "loss": ["huber", "mse"]}
# Ways to turn a trained network into a distance; all are tried for every network at no extra training cost.
SCORINGS = [("absolute", 1.0), ("square", 1.0), ("absolute", 0.5), ("absolute", 0.0), ("square", 0.0)]
MIXTURE_PARTS = 6


def candidates(count, seed):
    """The default setting, then a reproducible random search without repeats."""
    rng = random.Random(seed)
    found = [dict(DEFAULT)]
    while len(found) < count:
        item = {key: rng.choice(values) for key, values in CHOICES.items()}
        if item["latent"] < item["hidden"][-1] and item not in found:       # the middle must be the narrowest part
            found.append(item)
    return found[:count]


# ----------------------------------------------------------------------------- one network

def build(n_features, params):
    """input -> (noise) -> hidden layers -> bottleneck -> mirrored hidden layers -> output of the same size."""
    keras = tensorflow().keras
    layers, regular = keras.layers, keras.regularizers.l2(params["l2"]) if params["l2"] else None

    def dense(units, activation, name):
        return layers.Dense(units, activation=activation, kernel_regularizer=regular, name=name)

    model = keras.Sequential(name="autoencoder")
    model.add(keras.Input((n_features,)))
    if params["noise"]:
        model.add(layers.GaussianNoise(params["noise"], name="noise"))           # denoising: learn structure, not copies
    for i, units in enumerate(params["hidden"], start=1):
        model.add(dense(units, params["activation"], f"encoder_{i}"))
        if params["dropout"]:
            model.add(layers.Dropout(params["dropout"], name=f"dropout_{i}"))
    model.add(dense(params["latent"], params["activation"], "bottleneck"))
    for i, units in enumerate(reversed(params["hidden"]), start=1):
        model.add(dense(units, params["activation"], f"decoder_{i}"))
    model.add(layers.Dense(n_features, activation="linear", name="rebuilt"))
    model.compile(optimizer=keras.optimizers.Adam(params["learning_rate"]), loss=params["loss"])
    return model


def to_network(model):
    """Copy the Dense weights of a Keras model into the NumPy engine (noise and dropout act only in training)."""
    return Network([(*layer.get_weights(), layer.activation.__name__) for layer in model.layers
                    if layer.__class__.__name__ == "Dense"])


def fit_network(Z_fit, Z_reference, params, epochs, patience, seed):
    """Mini-batch gradient descent with Adam, early stopping and a falling learning rate.

    The loop is written with tf.GradientTape and compiled into one TensorFlow graph per epoch
    (@tf.function). For a small network this is about 8 times faster than model.fit(), whose
    per-batch overhead is larger than the arithmetic itself.
    """
    tf = tensorflow()
    tf.keras.backend.clear_session()
    tf.keras.utils.set_random_seed(seed)
    model = build(Z_fit.shape[1], params)
    optimizer, loss_of = model.optimizer, tf.keras.losses.get(params["loss"])
    optimizer.build(model.trainable_variables)
    data, reference = tf.constant(Z_fit), tf.constant(Z_reference)
    size = min(params["batch_size"], len(Z_fit))

    @tf.function
    def train_epoch(order):
        total, steps = tf.constant(0.0), tf.shape(order)[0] // size
        for step in tf.range(steps):
            batch = tf.gather(data, order[step * size:(step + 1) * size])
            with tf.GradientTape() as tape:                                  # forward pass, error, gradients
                loss = tf.reduce_mean(loss_of(batch, model(batch, training=True)))
                penalised = loss + tf.add_n(model.losses) if model.losses else loss
            optimizer.apply_gradients(zip(tape.gradient(penalised, model.trainable_variables), model.trainable_variables))
            total += loss
        return total / tf.cast(steps, tf.float32)

    @tf.function
    def reference_error():
        return tf.reduce_mean(loss_of(reference, model(reference, training=False)))

    rng = np.random.default_rng(seed)
    best, best_weights, waited, history = np.inf, model.get_weights(), 0, {"loss": [], "val_loss": []}
    for _epoch in range(epochs):
        loss = float(train_epoch(tf.constant(rng.permutation(len(Z_fit)).astype(np.int32))))
        error = float(reference_error())
        history["loss"].append(round(loss, 5))
        history["val_loss"].append(round(error, 5))
        if error < best * 0.999:                                             # still improving on lines it does not train on
            best, best_weights, waited = error, model.get_weights(), 0
        else:
            waited += 1
            if waited >= patience:                                           # early stopping
                break
            if waited % max(2, patience // 3) == 0:                          # a plateau: take smaller steps
                optimizer.learning_rate.assign(optimizer.learning_rate * 0.5)
    model.set_weights(best_weights)
    return model, history


# ----------------------------------------------------------------------------- a whole engine

def fit_engine(X_normal, params, epochs, patience, seed, networks=1, scoring=SCORINGS[0], progress=None):
    """Train `networks` autoencoders on normal rows. Returns (engine, keras models, training histories).

    15 % of the normal rows never train a network: they decide when to stop and show what a usual
    rebuilding error is on lines the network has not seen.
    """
    rng = np.random.default_rng(seed)
    order = rng.permutation(len(X_normal))
    held = max(50, int(round(REFERENCE_SHARE * len(order))))
    reference, fit = X_normal[order[:held]], X_normal[order[held:]]
    preprocessor = Preprocessor().fit(fit)
    Z_fit, Z_reference = preprocessor.transform(fit), preprocessor.transform(reference)
    models, copies, mixtures, histories = [], [], [], []
    for n in range(networks):
        model, history = fit_network(Z_fit, Z_reference, params, epochs, patience, seed + 101 * n)
        copy = to_network(model)
        mixture = GaussianMixture(MIXTURE_PARTS, reg_covar=1e-3, random_state=seed).fit(copy.run(Z_fit)[0])
        models.append(model)
        copies.append(copy)
        mixtures.append(mixture)
        histories.append(history)
        if progress and networks > 1:
            progress(f"  network {n + 1}/{networks}: {len(history['loss'])} epochs, validation error {min(history['val_loss']):.4f}")
    engine = NoveltyEngine(preprocessor, copies, mixtures, *scoring).calibrate(reference)
    engine.reference_rows = reference
    return engine, models, histories


def with_scoring(engine, scoring):
    """The same networks with another way of measuring the distance."""
    other = NoveltyEngine(engine.preprocessor, engine.networks, engine.mixtures, *scoring)
    return other.calibrate(engine.reference_rows)
