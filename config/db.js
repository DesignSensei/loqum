// config/db.js

const mongoose = require("mongoose");
const logger = require("../utils/logger");

// Enable only after the target database passes deployment verification.
const managedIndexes = process.env.LOQUM_MANAGED_MODEL_INDEXES === "true";

if (managedIndexes) {
  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);
}

const connectDB = async () => {
  if (managedIndexes) {
    await mongoose.connect(process.env.MONGO_URI, {
      autoIndex: false,
      autoCreate: false,
    });
  } else {
    await mongoose.connect(process.env.MONGO_URI);
  }

  if (managedIndexes) {
    logger.info("Model collections and indexes managed by deployment preparation.");
  }

  logger.info("Connected to MongoDB");
};

module.exports = connectDB;
