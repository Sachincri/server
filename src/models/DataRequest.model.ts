import mongoose, { Document, Schema } from "mongoose";

export type DataRequestType = "access" | "deletion" | "correction" | "grievance";
export type DataRequestStatus = "pending" | "in_progress" | "completed" | "rejected";

export interface IDataRequest extends Document {
  userId: mongoose.Types.ObjectId;
  type: DataRequestType;
  status: DataRequestStatus;
  subject?: string;
  notes?: string;
  adminNotes?: string;
  resolvedBy?: mongoose.Types.ObjectId | null;
  resolvedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const dataRequestSchema = new Schema<IDataRequest>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ["access", "deletion", "correction", "grievance"],
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["pending", "in_progress", "completed", "rejected"],
      default: "pending",
      index: true,
    },
    subject: {
      type: String,
      trim: true,
      maxlength: 200,
    },
    notes: {
      type: String,
      trim: true,
      maxlength: 2000,
    },
    adminNotes: {
      type: String,
      trim: true,
      maxlength: 2000,
    },
    resolvedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

dataRequestSchema.index({ status: 1, createdAt: -1 });

const DataRequest = mongoose.model<IDataRequest>("DataRequest", dataRequestSchema);

export default DataRequest;
