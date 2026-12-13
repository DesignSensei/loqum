// Append-only application audit records; no raw tokens, passwords or credentials.
const mongoose = require("mongoose");

const state = new mongoose.Schema({
  level: { type: String, enum: ["admin", "super_admin"], required: true },
  status: { type: String, required: true },
  invitationPending: { type: Boolean, required: true },
  verified: { type: Boolean, required: true },
}, { _id: false });

const schema = new mongoose.Schema({
  action: { type: String, required: true, enum: [
    "bootstrap", "invited", "invitation_resent", "invitation_accepted",
    "access_level_changed", "suspended", "restored", "revoked"
  ] },
  actor: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  target: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  before: { type: state, default: null },
  after: { type: state, required: true },
}, { timestamps: { createdAt: true, updatedAt: false } });

schema.index({ target: 1, createdAt: -1 });
module.exports = mongoose.model("AdminAccessEvent", schema);
