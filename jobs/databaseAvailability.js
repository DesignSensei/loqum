// jobs/databaseAvailability.js

const mongoose = require("mongoose");
const logger = require("../utils/logger");

const connection = mongoose.connection;

const events = [
  "connected",
  "reconnected",
  "disconnected",
  "close",
];

let monitoring = false;
let lastAvailable = null;

function canRun() {
  const available =
    connection.readyState === 1 &&
    Boolean(connection.db);

  if (monitoring && available !== lastAvailable) {
    const previous = lastAvailable;

    lastAvailable = available;

    if (!available) {
      logger.warn(
        "MongoDB unavailable. New background job executions paused."
      );
    } else if (previous === false) {
      logger.info(
        "MongoDB connection restored. Background job executions resumed."
      );
    }
  }

  return available;
}

function onConnectionChange() {
  canRun();
}

function startMonitoring() {
  if (monitoring) return;

  monitoring = true;
  lastAvailable = null;

  for (const event of events) {
    connection.on(event, onConnectionChange);
  }

  canRun();
}

function stopMonitoring() {
  for (const event of events) {
    connection.removeListener(
      event,
      onConnectionChange
    );
  }

  monitoring = false;
  lastAvailable = null;
}

module.exports = {
  canRun,
  startMonitoring,
  stopMonitoring,
};
